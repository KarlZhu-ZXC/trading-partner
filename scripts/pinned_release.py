"""Seal, select and run prepared releases without editing launchd or migrating a database."""

from __future__ import annotations

import argparse
import ast
import fcntl
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import tempfile
from contextlib import closing
from datetime import date
from pathlib import Path
from typing import Any

_ROLES = {
    "api": ("interfaces.console.server",),
    "mcp": ("interfaces.mcp.server",),
    "activity": ("interfaces.cli.trade_retro", "activity", "--summary"),
    "weekly-export": ("interfaces.cli.trade_retro", "weekly", "--export-obsidian"),
    "post-market-sync": ("interfaces.cli.post_market_sync",),
    "monitor": ("interfaces.cli.monitor_run", "due"),
    "post-market": ("interfaces.cli.us_post_market_automation",),
    "daily": ("interfaces.cli.trade_retro", "activity", "--days", "1", "--summary"),
    "weekly": ("interfaces.cli.trade_retro", "weekly", "--no-llm"),
    "monthly": ("interfaces.cli.trade_retro", "activity", "--days", "30", "--summary"),
}
_MANIFEST = "release.json"
_STATE = "selection.json"


def _slot(store: Path, name: str) -> Path:
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}", name):
        raise ValueError("Invalid release name")
    root = store.resolve(strict=True) / name
    if root.is_symlink() or not root.is_dir() or (root / ".git").exists():
        raise ValueError("Expected a dedicated release directory")
    return root


def _sha(file: Path) -> str:
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _write(file: Path, value: dict[str, Any]) -> None:
    with tempfile.NamedTemporaryFile("w", dir=file.parent, delete=False) as tmp:
        try:
            json.dump(value, tmp, sort_keys=True)
            tmp.flush()
            os.fsync(tmp.fileno())
            os.replace(tmp.name, file)
        finally:
            Path(tmp.name).unlink(missing_ok=True)


def _files(root: Path, cache: Path):
    """Walk once in Path order. Never follow links, including directory links."""
    with os.scandir(root) as scan:
        children = sorted(scan, key=lambda entry: entry.name)
    for entry in children:
        path = root / entry.name
        if entry.name == "__pycache__":
            continue
        if entry.is_dir(follow_symlinks=False):
            if entry.name in {".env", "runtime.env"} or entry.name.startswith(".env."):
                raise ValueError("Environment file in release")
            if path != cache:
                yield from _files(path, cache)
        elif entry.is_symlink():
            yield path, True
        elif entry.is_file(follow_symlinks=False):
            yield path, False
        else:
            raise ValueError("Unexpected release input")


def _inventory(root: Path) -> dict[str, Any]:
    for directory in (root, root / "console"):
        if any((directory / n).exists() for n in ("data", "runtime.env", ".env")) or any(
            directory.glob(".env.*")
        ):
            raise ValueError("Owner state cannot be part of a release")
    if (root / "config/account_basis_checkpoints.yaml").exists():
        raise ValueError("Private configuration in release")
    marker = root / "console/.next/BUILD_ID"
    if marker.resolve(strict=True) != marker:
        raise ValueError("Shared Web builds are not allowed")
    build = marker.read_text().strip()
    if not re.fullmatch(r"[\w-]{1,128}", build):
        raise ValueError("Invalid build ID")
    python = root / ".venv/bin/python"
    required = (
        "src/bootstrap.py",
        "pyproject.toml",
        "uv.lock",
        ".venv/pyvenv.cfg",
        "bin/node",
        "migrations/env.py",
        "config/vendor_chains.default.yaml",
        "console/package-lock.json",
        "console/node_modules/next/dist/bin/next",
        f"console/.next/static/{build}/_buildManifest.js",
    )
    for name in required:
        path = root / name
        if not path.is_file() or path.resolve() != path:
            raise ValueError("Incomplete or linked release inputs")
    if not os.access(python, os.X_OK) or not os.access(root / "bin/node", os.X_OK):
        raise ValueError("Missing interpreter")
    heads = [
        ast.literal_eval(node.value)
        for node in ast.parse((root / "src/application/ports/database.py").read_text()).body
        if isinstance(node, ast.AnnAssign)
        and isinstance(node.target, ast.Name)
        and node.target.id == "CURRENT_MIGRATION_HEAD"
        and node.value
    ]
    if len(heads) != 1 or not isinstance(heads[0], str):
        raise ValueError("Migration marker missing")
    tree = hashlib.sha256()
    for path, is_link in _files(root, root / "console/.next/cache"):
        rel = path.relative_to(root).as_posix()
        if (
            rel == _MANIFEST
            or "__pycache__" in path.parts
            or rel.startswith("console/.next/cache/")
        ):
            continue
        if path.name == "runtime.env" or path.name == ".env" or path.name.startswith(".env."):
            raise ValueError("Environment file in release")
        if is_link:
            resolved = path.resolve(strict=True)
            if not resolved.is_relative_to(root) and not (
                path.parent == python.parent and resolved == python.resolve()
            ):
                raise ValueError("Release points to a shared dependency")
            digest = "link:" + os.readlink(path)
        else:
            with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
                digest = hashlib.file_digest(stream, "sha256").hexdigest()
        tree.update(rel.encode() + b"\0" + digest.encode() + b"\0")
    return {
        "format": 1,
        "name": root.name,
        "build_id": build,
        "head": heads[0],
        "tree": tree.hexdigest(),
        "python": str(python.resolve()),
        "python_sha256": _sha(python),
        "roles": {name: list(argv) for name, argv in _ROLES.items()},
    }


def seal(store: Path, name: str, node: Path) -> str:
    root = _slot(store, name)
    manifest = root / _MANIFEST
    if manifest.exists() or manifest.is_symlink():
        raise ValueError("Use a new name for each release")
    target = root / "bin/node"
    if target.parent.is_symlink() or target.is_symlink() or target.exists():
        raise ValueError("Node target must be new")
    target.parent.mkdir(exist_ok=True)
    shutil.copy2(node.resolve(strict=True), target)
    try:
        inventory = _inventory(root)
        # Check the actual editable install, not just the presence of a lockfile.
        subprocess.run(
            [
                str(root / ".venv/bin/python"),
                "-I",
                "-B",
                "-c",
                "from importlib.util import find_spec; from pathlib import Path; "
                "import sys; p=Path.cwd(); assert Path(sys.prefix)==p/'.venv'; "
                "assert Path(find_spec('bootstrap').origin)==p/'src/bootstrap.py'; "
                "assert all(Path(find_spec(n).origin).is_relative_to(p/'.venv') "
                "for n in ('fastapi','sqlalchemy','uvicorn'))",
            ],
            cwd=root,
            check=True,
            env={"PATH": "/usr/bin:/bin"},
        )
        _write(manifest, inventory)
    except BaseException:
        target.unlink(missing_ok=True)
        raise
    return _sha(manifest)


def verify(store: Path, identity: dict[str, str]) -> dict[str, Any]:
    root = _slot(store, identity["name"])
    manifest = root / _MANIFEST
    if manifest.is_symlink() or _sha(manifest) != identity["digest"]:
        raise ValueError("Release receipt mismatch")
    expected: dict[str, Any] = json.loads(manifest.read_text())
    if _inventory(root) != expected:
        raise ValueError("Release contents changed")
    return expected


def _check_schema(database: Path, head: str) -> None:
    uri = database.resolve(strict=True).as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as connection:
        if connection.execute("SELECT version_num FROM alembic_version").fetchall() != [(head,)]:
            raise ValueError("Incompatible database. No release was selected.")


def _check_runtime(root: Path, home: Path, database: Path) -> None:
    # The actual settings loader checks permissions, root and resolved SQLite URL.
    subprocess.run(
        [
            str(root / ".venv/bin/python"),
            "-I",
            "-B",
            "-c",
            "from bootstrap import load_settings; load_settings()",
        ],
        cwd=root,
        env={
            "PATH": "/usr/bin:/bin",
            "RUNTIME_ROOT": str(home),
            "TP_PINNED_DATABASE": str(database),
            "HOME": str(Path.home()),
        },
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=True,
    )


def select_release(
    store: Path,
    expected: str,
    *,
    name: str | None = None,
    digest: str | None = None,
    database: Path | None = None,
    runtime: Path | None = None,
) -> dict[str, Any]:
    state = store / _STATE
    with (store / ".selection.lock").open("a") as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        old = json.loads(state.read_text()) if state.exists() else {}
        current = old.get("active")
        if (current["digest"] if current else "empty") != expected:
            raise ValueError("Active release changed")
        if name:
            if database is None or runtime is None or not digest:
                raise ValueError("Missing runtime or trusted digest")
            db, home = database.resolve(strict=True), runtime.resolve(strict=True)
            if (
                not home.is_dir()
                or home.is_relative_to(store.resolve())
                or db.is_relative_to(store.resolve())
            ):
                raise ValueError("Owner state must live outside the release store")
            if old and (old["database"], old["runtime"]) != (str(db), str(home)):
                raise ValueError("Changing the owner runtime requires another store")
            target = {"name": name, "digest": digest}
        else:
            if not old.get("previous"):
                raise ValueError("No previous release")
            target = old["previous"]
            db, home = Path(old["database"]), Path(old["runtime"])
        manifest = verify(store, target)
        _check_schema(db, manifest["head"])
        _check_runtime(_slot(store, target["name"]), home, db)
        if current != target:
            _write(
                state,
                {"active": target, "previous": current, "database": str(db), "runtime": str(home)},
            )
        return target


def command(store: Path, role: str) -> tuple[Path, list[str], dict[str, str]]:
    state = json.loads((store / _STATE).read_text())
    target = state["active"]
    manifest = verify(store, target)
    _check_schema(Path(state["database"]), manifest["head"])
    root = _slot(store, target["name"])
    env = {key: os.environ[key] for key in ("HOME", "TMPDIR", "LANG") if key in os.environ}
    env["PATH"] = str(root / "bin") + ":/usr/bin:/bin"
    if role == "web":
        web = root / "console"
        env["NEXT_TELEMETRY_DISABLED"] = "1"
        return (
            web,
            [
                str(root / "bin/node"),
                str(web / "node_modules/next/dist/bin/next"),
                "start",
                "--hostname",
                "127.0.0.1",
            ],
            env,
        )
    env.update(RUNTIME_ROOT=state["runtime"], TP_PINNED_DATABASE=state["database"])
    if role in ("daily", "weekly", "monthly"):
        env["TP_REVIEW_LAUNCH"] = role + ":" + target["digest"]
    return root, [str(root / ".venv/bin/python"), "-I", "-B", "-m", *_ROLES[role]], env


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("store", type=Path)
    subs = parser.add_subparsers(dest="action", required=True)
    for action in ("seal", "verify", "activate", "rollback", "run"):
        sub = subs.add_parser(action)
        if action in ("seal", "verify", "activate"):
            sub.add_argument("name")
        if action == "seal":
            sub.add_argument("--node", type=Path, required=True)
        if action in ("verify", "activate"):
            sub.add_argument("--digest", required=True)
        if action in ("activate", "rollback"):
            sub.add_argument("--expect", required=True)
        if action == "activate":
            sub.add_argument("--database", required=True, type=Path)
            sub.add_argument("--runtime", required=True, type=Path)
        if action == "run":
            sub.add_argument("role", choices=["web", *_ROLES])
            sub.add_argument("--through", type=date.fromisoformat)
            sub.add_argument("--days", type=int, choices=range(1, 93))
    args = parser.parse_args()
    store = args.store.resolve(strict=True)
    if args.action == "seal":
        print(seal(store, args.name, args.node))
    elif args.action == "verify":
        print(verify(store, {"name": args.name, "digest": args.digest})["build_id"])
    elif args.action == "activate":
        print(
            json.dumps(
                select_release(
                    store,
                    args.expect,
                    name=args.name,
                    digest=args.digest,
                    database=args.database,
                    runtime=args.runtime,
                )
            )
        )
    elif args.action == "rollback":
        print(json.dumps(select_release(store, args.expect)))
    else:
        if args.role == "activity":
            if not args.through or not args.days:
                parser.error("activity requires --through and --days")
        elif args.through or args.days:
            parser.error("Only activity accepts window arguments")
        cwd, argv, env = command(store, args.role)
        if args.role == "activity":
            argv.extend(["--through", args.through.isoformat(), "--days", str(args.days)])
        os.chdir(cwd)
        os.execve(argv[0], argv, env)


if __name__ == "__main__":
    main()
