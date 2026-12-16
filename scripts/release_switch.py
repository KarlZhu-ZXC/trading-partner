"""Explicit macOS Console switch for prepared releases, after backup and rehearsal."""

import argparse
import fcntl
import json
import os
import plistlib
import subprocess
import time
from pathlib import Path

import pinned_release as pinned
from release_readiness import probe_failure, ready


def wait(check, timeout):
    end = time.monotonic() + timeout
    while not check():
        if time.monotonic() >= end:
            raise TimeoutError("Console transition timed out")
        time.sleep(0.5)


class ConsoleJobs:
    def __init__(self, store):
        self.domain = f"gui/{os.getuid()}"
        self.jobs = {}
        for role in ("api", "web"):
            label = f"com.trading-partner.console-{role}"
            path = Path.home() / "Library/LaunchAgents" / (label + ".plist")
            spec = plistlib.loads(path.read_bytes())
            if spec["Label"] != label or spec["ProgramArguments"][-4:] != [
                str(store.parent / "pinned_release.py"),
                str(store),
                "run",
                role,
            ]:
                raise ValueError("Expected pinned local Console jobs")
            self.jobs[label] = path

    def loaded(self, label):
        return (
            subprocess.run(
                ["launchctl", "print", self.domain + "/" + label], capture_output=True, timeout=10
            ).returncode
            == 0
        )

    def stop(self):
        for label in reversed(self.jobs):
            if self.loaded(label):
                subprocess.run(
                    ["launchctl", "bootout", self.domain + "/" + label], check=True, timeout=30
                )
        wait(lambda: not any(self.loaded(job) for job in self.jobs), 45)

    def start(self):
        for label, path in self.jobs.items():
            if not self.loaded(label):
                subprocess.run(
                    ["launchctl", "bootstrap", self.domain, str(path)], check=True, timeout=30
                )


def transition(jobs, activate, restore, healthy):
    try:
        jobs.stop()
        activate()
        jobs.start()
        wait(lambda: healthy(False), 150)
    except BaseException:
        try:
            jobs.stop()
            restore()
        finally:
            jobs.start()
        wait(lambda: healthy(True), 150)
        raise


def check_current(root: Path) -> None:
    """Tolerate one transient cold start before stopping either existing service."""
    failure = probe_failure(root)
    if failure == "TEMPORARY_UNAVAILABLE":
        time.sleep(0.5)
        failure = probe_failure(root)
    if failure is not None:
        raise ValueError(f"Current Console is not ready ({failure})")


def switch(store, name, digest, expect):
    with (store / ".console-switch.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        state = store / "selection.json"
        before = json.loads(state.read_text())
        old = before["active"]
        if expect != old["digest"] or name == old["name"]:
            raise ValueError("Stale or unchanged selection")
        db = Path(before["database"])
        runtime = Path(before["runtime"])
        new = {"name": name, "digest": digest}
        for item in (old, new):
            manifest = pinned.verify(store, item)
            pinned._check_schema(db, manifest["head"])
            pinned._check_runtime(store / item["name"], runtime, db)
        jobs = ConsoleJobs(store)
        if not all(jobs.loaded(job) for job in jobs.jobs):
            raise ValueError("Current Console jobs are not loaded")
        check_current(store / old["name"])

        def activate():
            pinned.select_release(
                store, expect, name=name, digest=digest, database=db, runtime=runtime
            )

        def restore():
            if json.loads(state.read_text())["active"] == new:
                pinned.select_release(store, digest)

        def healthy(previous):
            target = old if previous else new
            if not ready(store / target["name"]):
                return False
            pinned.verify(store, target)
            return json.loads(state.read_text())["active"] == target

        transition(jobs, activate, restore, healthy)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("store", type=Path)
    parser.add_argument("name")
    parser.add_argument("--digest", required=True)
    parser.add_argument("--expect", required=True)
    args = parser.parse_args()
    switch(args.store.resolve(strict=True), args.name, args.digest, args.expect)
