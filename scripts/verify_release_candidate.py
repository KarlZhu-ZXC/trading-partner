"""Verify paired source, wheel and Console archives against a trusted release receipt."""

import argparse
import hashlib
import json
import tarfile
import zipfile
from pathlib import Path


def verify(directory: Path) -> str:
    receipt = json.loads((directory / "receipt.json").read_text())
    files = receipt["files"]
    wheels = [name for name in files
              if name.startswith("trading_partner-") and name.endswith(".whl")]
    expected_files = {"candidate-source.tar.gz", "console-build.tar.gz", *wheels}
    if len(wheels) != 1 or set(files) != expected_files:
        raise ValueError("Unexpected release artifact inventory")
    for name, expected in files.items():
        if Path(name).name != name:
            raise ValueError("Unexpected artifact path")
        with (directory / name).open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
                raise ValueError(f"Artifact checksum mismatch: {name}")

    source = hashlib.sha256()
    python = hashlib.sha256()
    with tarfile.open(directory / "candidate-source.tar.gz") as archive, zipfile.ZipFile(
        directory / wheels[0]
    ) as wheel:
        members = sorted(archive.getmembers(), key=lambda member: member.name)
        for member in members:
            stream = archive.extractfile(member)
            if not member.isfile() or stream is None:
                raise ValueError("Unexpected source archive entry")
            digest = hashlib.file_digest(stream, "sha256").digest()
            source.update(member.name.encode() + b"\0" + digest)
            if member.name.startswith("migrations/") and member.name.endswith(".py"):
                path = member.name.replace("migrations/", "trading_partner_migrations/", 1)
                if hashlib.sha256(wheel.read(path)).digest() != digest:
                    raise ValueError(f"Wheel migration mismatch: {path}")
            if member.name.startswith("src/") and member.name.endswith(".py"):
                name = member.name.removeprefix("src/")
                python.update(name.encode() + b"\0" + digest)
                if hashlib.sha256(wheel.read(name)).digest() != digest:
                    raise ValueError(f"Wheel source mismatch: {name}")
        if source.hexdigest() != receipt["source_tree_sha256"]:
            raise ValueError("Source tree fingerprint mismatch")
        if python.hexdigest() != receipt["python_source_sha256"]:
            raise ValueError("Python source fingerprint mismatch")
    with tarfile.open(directory / "console-build.tar.gz") as archive:
        marker = archive.extractfile("console/.next/BUILD_ID")
        if marker is None or marker.read().decode().strip() != receipt["console_build_id"]:
            raise ValueError("Console build ID mismatch")
        archive.getmember(f"console/.next/static/{receipt['console_build_id']}/_buildManifest.js")
    return receipt["console_build_id"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    print(verify(parser.parse_args().directory))
