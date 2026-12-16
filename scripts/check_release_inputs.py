"""Verify the local release inputs against one committed tree, without modifying the index."""

import argparse
import ast
import hashlib
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
INPUTS = (
    "src", "migrations", "alembic.ini", "pyproject.toml", "uv.lock", "scripts",
    "config", "console/app", "console/public", "console/dev", "console/scripts",
    "console/package.json", "console/package-lock.json", "console/next.config.mjs",
    "console/proxy.ts", "console/tsconfig.json",
)
REQUIRED = {
    "src/bootstrap.py", "src/application/ports/database.py", "pyproject.toml", "uv.lock",
    "config/vendor_chains.default.yaml", "migrations/env.py", "alembic.ini",
    "scripts/pinned_release.py", "scripts/project_mcp.py", "console/app/page.tsx",
    "console/package.json", "console/package-lock.json", "console/next.config.mjs",
}


def _constants(path: Path) -> dict[str, str | None]:
    result: dict[str, str | None] = {}
    for node in ast.parse(path.read_bytes()).body:
        if isinstance(node, (ast.Assign, ast.AnnAssign)):
            target = node.target if isinstance(node, ast.AnnAssign) else node.targets[0]
            if isinstance(target, ast.Name) and target.id in {
                "revision", "down_revision", "CURRENT_MIGRATION_HEAD",
            }:
                if target.id in result or not isinstance(node.value, ast.Constant):
                    raise ValueError("Expected a single literal migration identity")
                value = node.value.value
                if value is not None and (not isinstance(value, str) or not value.strip()):
                    raise ValueError("Expected a nonempty migration identifier")
                result[target.id] = value
    return result


def migration_head(root: Path) -> str:
    head = _constants(root / "src/application/ports/database.py")["CURRENT_MIGRATION_HEAD"]
    parents: dict[str, str | None] = {}
    for path in (root / "migrations/versions").glob("*.py"):
        if path.name == "__init__.py":
            continue
        fields = _constants(path)
        revision = fields["revision"]
        if not revision or revision in parents:
            raise ValueError("Invalid or duplicate migration")
        parents[revision] = fields["down_revision"]
    current = head
    while current is not None:
        if current not in parents:
            raise ValueError("Missing migration or cyclic chain")
        current = parents.pop(current)
    if not head or parents:
        raise ValueError("Migration head does not cover every migration")
    return head


def check(root: Path, revision: str) -> tuple[str, int, str]:
    def git(*args: str) -> bytes:
        return subprocess.check_output(["git", *args], cwd=root)

    resolved = git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}")
    commit = resolved.decode().strip()
    objects = {}
    for entry in git("ls-tree", "-rz", commit, "--", *INPUTS).split(b"\0"):
        if entry:
            meta, name = entry.decode().split("\t", 1)
            objects[name] = meta.split()[2]
    local = set(git("ls-files", "-coz", "--exclude-standard", "--", *INPUTS).decode().split("\0"))
    local.discard("")
    if not local.issuperset(REQUIRED) or local != objects.keys():
        raise ValueError("Missing release inputs or uncommitted files in the release scope")
    for name, expected in objects.items():
        path = root / name
        if (
            path.resolve() != path or not path.is_file()
            or path.name.startswith((".env", "runtime.env"))
            or path.name == "account_basis_checkpoints.yaml"
        ):
            raise ValueError("Unsafe release input")
        digest = hashlib.new("sha256" if len(expected) == 64 else "sha1")
        digest.update(f"blob {path.stat().st_size}\0".encode())
        digest.update(path.read_bytes())
        if digest.hexdigest() != expected:
            raise ValueError("Release inputs differ from the requested commit")
    return commit, len(objects), migration_head(root)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision", default="HEAD")
    print(*check(ROOT, parser.parse_args().revision))
