"""Ensure .env is gitignored."""

from __future__ import annotations

import subprocess
from pathlib import Path


def test_private_paths_are_ignored(project_root: Path, tmp_path: Path) -> None:
    # Isolate the rules from installed symlinks and the user's global excludes.
    if (project_root / ".git").exists():
        assert not subprocess.check_output(
            ["git", "ls-files", "--", ".env", "runtime.env"], cwd=project_root,
        )
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    (tmp_path / ".gitignore").write_bytes((project_root / ".gitignore").read_bytes())
    paths = (
        ".env",
        "runtime.env",
        "runtime.env.backup",
        "data/trading_partner.db",
        "data/state/us_post_market_monitor_session.txt",
        "data/secrets/schwab_tokens.json",
        "data/artifacts/technical/chart.png",
        "data/backups/trading-partner-test.db",
    )
    result = subprocess.run(
        ["git", "-c", "core.excludesFile=/dev/null", "check-ignore", "--stdin"],
        cwd=tmp_path,
        input="\n".join((*paths, ".env.example")),
        text=True,
        check=False,
        capture_output=True,
    )
    assert result.returncode == 0
    assert set(result.stdout.splitlines()) == set(paths)
