"""Start a trusted release in a disposable directory and read, save and reopen a fixture note."""

import argparse
import hashlib
import os
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

from verify_release_candidate import verify

SEED_AND_SERVE = """
import hashlib, os, sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
import uvicorn
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine
from domain.external_note.enums import NoteCoverage, NoteSpeakerKind
from domain.external_note.models import (
    AttributedNoteBlock, ExternalNoteIdentity, ExternalNoteRevision,
)
from infrastructure.config.settings import PROJECT_ROOT
from infrastructure.persistence.external_note_repository import SqlAlchemyExternalNoteRepository
def offline(event, args):
    if event == "socket.connect":
        raise RuntimeError("Upstream transports are disabled in this rehearsal")
sys.addaudithook(offline)
assert PROJECT_ROOT == Path.cwd()
url = os.environ["DATABASE_URL"]
cfg = Config()
cfg.set_main_option("script_location", str(PROJECT_ROOT / "migrations"))
cfg.attributes["database_url"] = url
command.upgrade(cfg, "head")
engine = create_engine(url)
repo = SqlAlchemyExternalNoteRepository(engine)
at = datetime.now(UTC) - timedelta(days=1)
suffix = "00000000-0000-7000-8000-000000000001"
key = "external_note_" + suffix
rid = "external_note_revision_" + suffix
title, body = "Release verification", "Synthetic source passage"
repo.append_identity(ExternalNoteIdentity(key, "MOOMOO_NOTE", "fixture", title, None, at, at))
repo.append_revision(ExternalNoteRevision(rid, key, 1, hashlib.sha256(body.encode()).hexdigest(),
    "v1", title, body, body, NoteCoverage.FULL, at, at, "PRIVATE", (), (),
    (AttributedNoteBlock(0, NoteSpeakerKind.USER, "USER", body),)))
engine.dispose()
uvicorn.run("interfaces.console.api:app", host="127.0.0.1", port=int(sys.argv[1]), access_log=False)
"""

BROWSER = """
const { chromium, expect } = require("@playwright/test");
(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const [url, build] = process.argv.slice(1);
    const response = await page.request.get(url + "/api/console/api/runtime-identity");
    const state = (await response.json()).runtime_identity;
    if (response.headers()["x-trading-partner-web-build"] !== build ||
        state.next_build_id !== build || !state.schema_compatible ||
        state.schema_actual_heads?.join() !== process.env.EXPECTED_MIGRATION_HEAD ||
        state.python_source_sha256_on_disk !== process.env.EXPECTED_PYTHON_SOURCE ||
        state.python_source_changed_since_start !== false) throw Error("Runtime identity mismatch");
    for (const route of ["/decision-workbench","/research","/portfolio","/operations","/monitors",
      "/instrument","/playbook","/agenda","/capabilities","/charts","/chat","/scorecards",
      "/lan-login","/retro","/_next/static/" + build + "/_buildManifest.js"]) {
      const expected = {"/chat":"/?agent=open", "/retro":"/decision-workbench#reviews"}[route];
      const asset = await page.request.get(url + route, {maxRedirects:0});
      if (expected) {
        const location = asset.headers().location;
        if (![307,308].includes(asset.status()) || !location ||
            new URL(location, url).href !== url + expected) throw Error("Bad redirect " + route);
      } else if (asset.status() !== 200) throw Error("Bad route " + route);
    }
    if ((await page.request.get(url + "/design-system")).status() !== 404)
      throw Error("Unexpected preview exposure");
    await page.goto(url);
    await page.getByRole("button", {name:"打开笔记 · Release verification", exact:true}).click();
    await expect(page.getByText("Synthetic source passage",{exact:true}).first()).toBeVisible();
    const composer = page.getByRole("region", {name:"Personal Conclusion"});
    await page.getByText("我的结论",{exact:true}).first().click();
    await composer.getByLabel("我的结论").fill("Synthetic receipt check");
    await composer.getByRole("button",{name:"保存我的结论",exact:true}).click();
    const saved = composer.getByText("本次结论已保存并关联到当前笔记版本。");
    await expect(saved).toBeVisible();
    await page.reload();
    await page.getByText("我的结论",{exact:true}).first().click();
    await composer.getByRole("button",{name:"阅读已存结论",exact:true}).click();
    const readback = composer.getByRole("region",{name:"Saved Conclusion Text"});
    await expect(readback).toContainText("Synthetic receipt check");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
"""


def port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def start(stack, command, directory, env, probe):
    process = subprocess.Popen(command, cwd=directory, env=env, stdout=subprocess.DEVNULL)

    def stop():
        process.terminate()
        try:
            process.wait(5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()

    stack.callback(stop)
    for _ in range(200):
        if process.poll() is not None:
            raise RuntimeError("Candidate process exited during startup")
        try:
            with urlopen(probe, timeout=2) as response:
                if response.status == 200:
                    return
        except (URLError, TimeoutError):
            time.sleep(0.15)
    raise RuntimeError("Candidate process did not become ready")


def server_fingerprint(web: Path) -> bytes:
    """Include new route cache files as well as changes to existing server assets."""
    server = web / ".next/server"
    digest = hashlib.sha256()
    for path in sorted(server.rglob("*")):
        if path.is_file():
            digest.update(path.relative_to(server).as_posix().encode() + b"\0")
            with path.open("rb") as stream:
                digest.update(hashlib.file_digest(stream, "sha256").digest())
    return digest.digest()


def smoke(release: Path, staging: Path, offline: bool) -> None:
    import json
    import sqlite3

    build = verify(release)
    receipt = json.loads((release / "receipt.json").read_text())
    with tempfile.TemporaryDirectory(dir=staging, prefix="release-smoke-") as temporary:
        work = Path(temporary).resolve()
        source = work / "source"
        source.mkdir()
        for name in ("candidate-source.tar.gz", "console-build.tar.gz"):
            with tarfile.open(release / name) as archive:
                archive.extractall(source, filter="data")
        env = {
            k: os.environ[k]
            for k in (
                "PATH",
                "HOME",
                "LANG",
                "UV_CACHE_DIR",
                "npm_config_cache",
                "PLAYWRIGHT_BROWSERS_PATH",
            )
            if k in os.environ
        }
        env.update(TMPDIR=str(work), NEXT_TELEMETRY_DISABLED="1", UV_LINK_MODE="copy")
        flags = ["--offline"] if offline else []
        subprocess.run(
            ["uv", "venv", "--python", sys.executable, str(work / "venv")],
            cwd=work,
            env=env,
            check=True,
        )
        python = str(work / "venv/bin/python")
        (wheel,) = release.glob("trading_partner-*.whl")
        package = f"trading-partner[console] @ {wheel.resolve().as_uri()}"
        subprocess.run(
            ["uv", "pip", "install", *flags, "--python", python, package],
            cwd=work,
            env=env,
            check=True,
        )
        web = source / "console"
        subprocess.run(
            ["npm", "ci", *flags, "--no-audit", "--no-fund"], cwd=web, env=env, check=True
        )
        db = work / "fixture.db"
        api_port = port()
        api = f"http://127.0.0.1:{api_port}"
        env.update(
            APP_NAME="candidate",
            APP_ENV="test",
            LOG_LEVEL="WARNING",
            MCP_SERVER_NAME="rc",
            DEFAULT_TIMEZONE="UTC",
            PROVIDER_TIMEOUT_SECONDS="1",
            DATABASE_URL=f"sqlite:///{db}",
            RUNTIME_ROOT=str(work / "runtime"),
            PYTHONPATH=str(source / "src"),
            TRADING_PARTNER_CONSOLE_BACKEND=api,
            EXPECTED_PYTHON_SOURCE=receipt["python_source_sha256"],
            EXPECTED_MIGRATION_HEAD=receipt["migration_head"],
        )
        original_server = server_fingerprint(web)
        with ExitStack() as stack:
            start(
                stack,
                [python, "-c", SEED_AND_SERVE, str(api_port)],
                source,
                env,
                api + "/api/session",
            )
            web_port = port()
            url = f"http://127.0.0.1:{web_port}"
            start(
                stack,
                [
                    "node",
                    "node_modules/next/dist/bin/next",
                    "start",
                    "--hostname",
                    "127.0.0.1",
                    "--port",
                    str(web_port),
                ],
                web,
                env,
                url,
            )
            subprocess.run(["node", "-e", BROWSER, url, build], cwd=web, env=env, check=True)
        if server_fingerprint(web) != original_server:
            raise ValueError("Serving the Console changed the sealed server files")
        with sqlite3.connect(db) as conn:
            if conn.execute("SELECT count(*) FROM journal_entries").fetchone() != (
                1,
            ) or conn.execute("SELECT count(*) FROM decision_records").fetchone() != (0,):
                raise ValueError("Unexpected synthetic record counts")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release", type=Path)
    parser.add_argument(
        "--staging", type=Path, required=True, help="Existing build-staging directory"
    )
    parser.add_argument("--offline", action="store_true")
    args = parser.parse_args()
    smoke(args.release, args.staging, args.offline)
    print("Release identity, synthetic save and exact readback verified.")
