"""Preview by default. Deploy one committed, schema-compatible macOS release."""

import argparse
import fcntl
import json
import os
import plistlib
import re
import shutil
import sqlite3
import subprocess
import tarfile
import tempfile
import time
from contextlib import closing
from pathlib import Path

import check_distribution_contents
import check_release_inputs as inputs
import pinned_release as pinned
import release_switch

ROOT = inputs.ROOT


def backup(store, state, directory):
    directory.mkdir(mode=0o700)
    pinned._write(directory / "selection.json", state)
    source = Path(state["database"]).as_uri() + "?mode=ro"
    copy = directory / "runtime.db"
    with closing(sqlite3.connect(source, uri=True)) as db, closing(sqlite3.connect(copy)) as dest:
        db.backup(dest)
        if (
            dest.execute("PRAGMA integrity_check").fetchall() != [("ok",)]
            or dest.execute("PRAGMA foreign_key_check").fetchone()
        ):
            raise ValueError("Invalid backup")
    head = pinned.verify(store, state["active"])["head"]
    pinned._check_schema(copy, head)
    pinned._write(directory / "receipt.json", {"sha256": pinned._sha(copy), "head": head})


def referenced(root):
    path = str(root)
    for plist in (Path.home() / "Library/LaunchAgents").glob("com.trading-partner*.plist"):
        if path in str(plistlib.loads(plist.read_bytes())):
            return True
    # Check command lines as well as open files, including working directories.
    for args in (["ps", "-axo", "command="], ["lsof", "-nP", "-Fn", "-u", str(os.getuid())]):
        result = subprocess.run(args, check=True, capture_output=True, timeout=30)
        if result.stderr or not result.stdout or os.fsencode(path) in result.stdout:
            return True
    return False


def prune(store, retired):
    """Only the former rollback slot from this successful switch may be reclaimed."""
    if not retired or not re.fullmatch(r"v\d+\.\d+\.\d+-[a-f0-9]{7,40}", retired["name"]):
        return
    with (
        (store / ".console-switch.lock").open("a") as switch,
        (store / ".selection.lock").open("a") as selection,
    ):
        for lock in (switch, selection):
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        state = json.loads((store / "selection.json").read_text())
        root = pinned._slot(store, retired["name"])
        if any(item["name"] == root.name for item in (state["active"], state["previous"])):
            return
        if os.path.lexists(root / ".keep"):
            return
        pinned.verify(store, retired)
        if referenced(root) or os.path.lexists(root / ".keep"):
            return
        shutil.rmtree(root)
        print("Removed retired release", root.name)


def run(*args, cwd=ROOT):
    subprocess.run(args, cwd=cwd, check=True)


def output(*args):
    return subprocess.check_output(args, cwd=ROOT, text=True).strip()


def prepare(root, commit, work):
    archive = work / "release.tar"
    run(
        "git",
        "archive",
        "-o",
        archive,
        commit,
        "--",
        *inputs.INPUTS,
        "README.md",
        "LICENSE",
        "NOTICE",
    )
    with tarfile.open(archive) as source:
        source.extractall(root, filter="data")
    run("uv", "sync", "--locked", "--no-dev", "--extra", "all", cwd=root)
    run("npm", "ci", "--no-fund", "--no-audit", cwd=root / "console")
    run("npm", "run", "build:release", cwd=root / "console")
    return pinned.seal(root.parent, root.name, Path(shutil.which("node")))


def publish(commit, tag, work, digest):
    dist = work / "dist"
    notes = work / "notes.md"
    notes.write_text(output("git", "show", f"{commit}:docs/releases/{tag}.md"))
    src = work / "source"
    run("git", "archive", "-o", work / "public.tar", commit)
    with tarfile.open(work / "public.tar") as archive:
        archive.extractall(src, filter="data")
    run("uv", "build", "--out-dir", dist, cwd=src)
    assets = sorted((*dist.glob("*.whl"), *dist.glob("*.tar.gz")))
    if (
        len(assets) != 2
        or not any(asset.suffix == ".whl" for asset in assets)
        or not any(asset.name.endswith(".tar.gz") for asset in assets)
        or check_distribution_contents.main(assets)
    ):
        raise ValueError("Unexpected distribution")
    info = dist / "BUILD_INFO.json"
    pinned._write(info, {"version": tag, "commit": commit, "release_sha256": digest})
    assets.append(info)
    sums = dist / "SHA256SUMS"
    sums.write_text("".join(f"{pinned._sha(p)}  {p.name}\n" for p in assets))
    assets.append(sums)
    run("git", "push", "origin", f"{commit}:refs/heads/main")
    for _ in range(24):
        job = output(
            "gh",
            "run",
            "list",
            "--workflow",
            "quality.yml",
            "--commit",
            commit,
            "--branch",
            "main",
            "--event",
            "push",
            "--limit",
            "1",
            "--json",
            "databaseId",
            "--jq",
            ".[0].databaseId // empty",
        )
        if job.isdigit():
            break
        time.sleep(5)
    else:
        raise TimeoutError("Missing quality workflow for this commit")
    run("gh", "run", "watch", job, "--exit-status")
    run(
        "gh",
        "release",
        "create",
        tag,
        "--draft",
        "--target",
        commit,
        "--title",
        tag,
        "--notes-file",
        notes,
        *assets,
    )
    run("gh", "release", "download", tag, "--dir", work / "remote")
    for asset in assets:
        if pinned._sha(work / "remote" / asset.name) != pinned._sha(asset):
            raise ValueError("Draft asset mismatch")
    if (
        output(
            "gh", "release", "view", tag, "--json", "targetCommitish", "--jq", ".targetCommitish"
        )
        != commit
    ):
        raise ValueError("Draft does not point to the deployed revision")
    run("gh", "release", "edit", tag, "--draft=false")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("store", type=Path)
    parser.add_argument("--deploy", metavar="EXPECTED_DIGEST")
    parser.add_argument("--staging", type=Path)
    parser.add_argument("--publish", action="store_true")
    parser.add_argument("--prune", action="store_true")
    args = parser.parse_args()
    store = args.store.resolve(strict=True)
    state = json.loads((store / "selection.json").read_text())
    current = state["active"]["digest"]
    commit, _, head = inputs.check(ROOT, "HEAD")
    version = output("git", "show", f"{commit}:src/application/__init__.py")
    tag = "v" + re.search(r'^__version__ = "(\d+\.\d+\.\d+)"$', version, re.M)[1]
    name = f"{tag}-{commit[:8]}"
    print("Current", current, "candidate", name, "schema", head)
    if not args.deploy:
        if args.prune or args.publish:
            parser.error("--publish and --prune require --deploy EXPECTED_DIGEST")
        return
    if current != args.deploy or not args.staging:
        parser.error("Check active digest and supply mounted external --staging")
    stage = args.staging.resolve(strict=True)
    if (
        stage.name != "build-staging"
        or not stage.is_dir()
        or not any(
            parent.is_mount() and parent.parent == Path("/Volumes") for parent in stage.parents
        )
        or stage.stat().st_dev == Path("/").stat().st_dev
    ):
        parser.error("Mounted external build-staging required")
    if args.publish:
        if os.environ.get("GH_REPO"):
            parser.error("Remove GH_REPO to use the checkout's GitHub repository")
        if output("git", "branch", "--show-current") != "main":
            parser.error("Publish only from main")
        run("git", "cat-file", "-e", f"{commit}:docs/releases/{tag}.md")
        if output("git", "ls-remote", "--tags", "origin", f"refs/tags/{tag}"):
            parser.error("Release tag already exists")
    os.umask(0o077)
    os.environ.update(TMPDIR=str(stage), UV_LINK_MODE="copy", NEXT_TELEMETRY_DISABLED="1")
    for key in ("VIRTUAL_ENV", "UV_PROJECT_ENVIRONMENT", "PYTHONPATH", "RUNTIME_ROOT"):
        os.environ.pop(key, None)
    pinned._check_schema(Path(state["database"]), head)
    root = store / name
    if root.exists():
        parser.error("Candidate already exists. Review its receipt before reuse.")
    backup(store, state, stage.parent / f"before-{name}-{time.time_ns()}")
    with tempfile.TemporaryDirectory(dir=stage) as directory:
        work = Path(directory)
        root.mkdir()
        try:
            digest = prepare(root, commit, work)
        except BaseException:
            shutil.rmtree(root)
            raise
        print("Sealed", name, digest)
        release_switch.switch(store, name, digest, current)
        if args.publish:
            release_switch.check_current(root)
            publish(commit, tag, work, digest)
        if args.prune:
            prune(store, state.get("previous"))


if __name__ == "__main__":
    main()
