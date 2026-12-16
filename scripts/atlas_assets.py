"""Prepare or restore an immutable atlas release. Never publish from this script."""

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def files(name):
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*", name):
        raise ValueError("Invalid atlas ID")
    return [
        f"maps/{name}.webp",
        f"maps/{name}.mini.webp",
        f"tile-sources/{name}/6.webps",
        f"tile-sources/{name}/7.webps",
    ]


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def release(name, hashes):
    fingerprint = hashlib.sha256(
        "".join(hashes[p] for p in files(name)).encode()
    ).hexdigest()
    return f"atlas-{name}-{fingerprint[:20]}"


def prepare(name, source):
    hashes = {p: digest(source / p) for p in files(name)}
    tag = release(name, hashes)
    target = ROOT / ".cache/atlas-assets" / tag
    target.mkdir(parents=True, exist_ok=True)
    for p in hashes:
        shutil.copyfile(source / p, target / Path(p).name)
    manifest = target.parent / (name + ".json")
    manifest.write_text(json.dumps({"tag": tag, "sha256": hashes}, indent=2) + "\n")
    print(f"Local files in {target}\nManifest in {manifest}")
    return manifest


def restore(manifest, source=None):
    name = manifest.stem
    data = json.loads(manifest.read_text())
    hashes = data["sha256"]
    if set(hashes) != set(files(name)) or not all(
        re.fullmatch("[0-9a-f]{64}", v) for v in hashes.values()
    ):
        raise ValueError("Unexpected inputs or digest format")
    if (ROOT / ".git").exists():
        tracked = subprocess.check_output(
            ["git", "ls-files", "--", *hashes], cwd=ROOT, text=True
        )
        if tracked.strip():
            raise ValueError(f"Release assets are still tracked by Git: {tracked}")
        ignored = subprocess.check_output(
            ["git", "check-ignore", "--", *hashes], cwd=ROOT, text=True
        )
        if set(ignored.splitlines()) != set(hashes):
            raise ValueError("Ignore all managed asset paths before activating a pin")
    tag = release(name, hashes)
    if tag != data["tag"]:
        raise ValueError("Release identifier does not match the manifest")
    if all(
        (ROOT / p).is_file() and digest(ROOT / p) == sha for p, sha in hashes.items()
    ):
        return
    with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
        stage = Path(tmp)
        if source is None:
            cmd = ["gh", "release", "download", tag, "--dir", tmp]
            if os.getenv("GITHUB_REPOSITORY"):
                cmd.extend(["--repo", os.environ["GITHUB_REPOSITORY"]])
            for p in hashes:
                cmd.extend(["--pattern", Path(p).name])
            subprocess.run(cmd, check=True)
        else:
            for p in hashes:
                shutil.copyfile(source / Path(p).name, stage / Path(p).name)
        for p, sha in hashes.items():
            if digest(stage / Path(p).name) != sha:
                raise ValueError(f"Checksum mismatch for {p}")
            if (ROOT / p).resolve() != ROOT / p:
                raise ValueError(f"Expected a regular path for {p}")
        for p in hashes:
            dest = ROOT / p
            dest.parent.mkdir(exist_ok=True, parents=True)
            os.replace(stage / dest.name, dest)
        print(f"Verified and restored {tag}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="mode", required=True)
    pack = commands.add_parser("prepare")
    pack.add_argument("name")
    pack.add_argument("directory", type=Path)
    hydrate = commands.add_parser("restore")
    hydrate.add_argument("--local", type=Path)
    args = parser.parse_args()
    if args.mode == "prepare":
        prepare(args.name, args.directory)
    else:
        for path in sorted((ROOT / "atlas-assets").glob("*.json")):
            restore(path, args.local)
