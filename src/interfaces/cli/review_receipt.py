"""Best-effort receipt for fixed summary and weekly entry points only."""

import json
import os
import re
import sys
import tempfile
from datetime import UTC, datetime
from pathlib import Path

_ARGUMENTS = {
    "daily": ["activity", "--days", "1", "--summary"],
    "monthly": ["activity", "--days", "30", "--summary"],
    "weekly": ["weekly", "--no-llm"],
}


class ReviewReceipt:
    def __init__(self) -> None:
        self.started = datetime.now(UTC)
        self.warnings = False
        self.launch = os.environ.pop("TP_REVIEW_LAUNCH", "")

    def finish(self, code: int) -> None:
        role, _, digest = self.launch.partition(":")
        if not (
            role in _ARGUMENTS and sys.argv[1:] == _ARGUMENTS[role]
            and re.fullmatch("[a-f0-9]{64}", digest)
            and os.environ.get("TP_PINNED_DATABASE")
            and os.environ.get("RUNTIME_ROOT")
        ):
            return
        root = Path(os.environ["RUNTIME_ROOT"])
        folder = root / "data" / "diagnostics" / "review-launches"
        try:
            if not root.is_absolute() or folder.resolve() != folder or not root.is_dir():
                return
            folder.mkdir(parents=True, mode=0o700, exist_ok=True)
            if folder.stat().st_mode & 0o077:
                return
            status = "FAILED" if code else "WARNINGS" if self.warnings else "EXIT_OK"
            data = {
                "role": role, "digest": digest, "status": status,
                "started_at": self.started.isoformat(),
                "completed_at": datetime.now(UTC).isoformat(),
            }
            with tempfile.NamedTemporaryFile("w", dir=folder, delete=False) as stream:
                path = Path(stream.name)
                try:
                    json.dump(data, stream)
                    stream.flush()
                    os.replace(path, path.with_suffix(".json"))
                finally:
                    path.unlink(missing_ok=True)
        except (OSError, RuntimeError):
            # The diagnostic must never retry a review or change its outcome.
            return
