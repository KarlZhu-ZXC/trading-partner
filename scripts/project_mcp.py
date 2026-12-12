"""Start project MCP with the installed daily runtime when the owner selected one."""

import os
from pathlib import Path


def main() -> None:
    install = Path.home() / "Library/Application Support/TradingPartner"
    launcher = install / "run"
    if launcher.is_file() or (install / "releases/selection.json").exists():
        os.execv(launcher, [str(launcher), "mcp"])
    os.execvp("uv", ["uv", "run", "trading-partner-mcp"])


if __name__ == "__main__":
    main()
