#!/usr/bin/env python3
"""Independently verify a WebRACK evaluator ZIP, receipt and deterministic rebuild."""
import argparse
import hashlib
import json
import pathlib
import subprocess
import sys
import tempfile
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
PREFIX = "WebRACK/"
MANIFEST = PREFIX + "EVALUATOR-MANIFEST.json"
MAX_MEMBER = 1024 * 1024 * 1024
MAX_TOTAL = 4 * MAX_MEMBER

def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()

def safe_path(path):
    if not path.startswith(PREFIX):
        return False
    relative = path[len(PREFIX):]
    parts = pathlib.PurePosixPath(relative).parts
    return (bool(parts) and "/".join(parts) == relative and
            ".." not in parts and "." not in parts and
            "\\" not in relative and not relative.startswith("/"))

def verify(archive_path, rebuild=False):
    archive_path = pathlib.Path(archive_path)
    if not archive_path.is_file():
        raise ValueError("Evaluator ZIP missing: " + str(archive_path))
    with zipfile.ZipFile(archive_path) as archive:
        infos = archive.infolist()
        names = [info.filename for info in infos]
        if len(names) != len(set(names)) or MANIFEST not in names:
            raise ValueError("Evaluator ZIP has duplicates or missing manifest")
        if any(not safe_path(name) for name in names):
            raise ValueError("Evaluator contains a nonportable or unsafe path")
        if any(name.startswith(PREFIX + excluded) for name in names for excluded in ("optional/", "dist/", ".git/")):
            raise ValueError("Evaluator contains an excluded runtime or build path")
        if any(info.file_size > MAX_MEMBER or info.is_dir() for info in infos):
            raise ValueError("Unexpected directory entry or oversized ZIP member")
        if sum(info.file_size for info in infos) > MAX_TOTAL:
            raise ValueError("Evaluator exceeds cumulative uncompressed size limit")
        for info in infos:
            if info.filename != MANIFEST and (info.external_attr >> 16) not in (0o100644, 0o100755):
                raise ValueError("Evaluator contains a symlink or nonregular ZIP member")
        manifest = json.loads(archive.read(MANIFEST))
        expected_commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
        expected_tree = subprocess.check_output(["git", "rev-parse", "HEAD^{tree}"], cwd=ROOT, text=True).strip()
        if manifest.get("commit") != expected_commit or manifest.get("tree") != expected_tree:
            raise ValueError("Evaluator source identity disagrees with current checkout")
        if manifest.get("profile") not in ("complete", "compact-evidence") or manifest.get("optional_runtime_included") is not False:
            raise ValueError("Evaluator disposition or runtime profile is invalid")
        listed = manifest.get("files")
        if not isinstance(listed, list) or len(listed) != len(names) - 1:
            raise ValueError("Evaluator manifest file count mismatch")
        expected_names = {PREFIX + entry["path"] for entry in listed}
        if expected_names != set(names) - {MANIFEST}:
            raise ValueError("Evaluator manifest does not exactly enumerate ZIP entries")
        for entry in listed:
            full = PREFIX + entry["path"]
            if not safe_path(full):
                raise ValueError("Unsafe manifest path: " + full)
            digest, size = hashlib.sha256(), 0
            with archive.open(full) as member:
                for chunk in iter(lambda: member.read(1024 * 1024), b""):
                    digest.update(chunk)
                    size += len(chunk)
            if size != entry.get("bytes") or digest.hexdigest() != entry.get("sha256"):
                raise ValueError("Evaluator member identity mismatch: " + full)
        for entry in manifest.get("omitted_evidence_images", []):
            if manifest["profile"] != "compact-evidence" or PREFIX + entry["path"] in names:
                raise ValueError("Invalid omitted-evidence record")
            if not entry.get("url", "").startswith("https://raw.githubusercontent.com/techrote/WebRACK/" + expected_commit + "/"):
                raise ValueError("Unpinned omitted-evidence reference")
        if manifest["profile"] == "complete" and manifest.get("omitted_evidence_images"):
            raise ValueError("Complete evaluator may not omit images")
    receipt_path = archive_path.with_suffix(".json")
    if not receipt_path.is_file():
        raise ValueError("Evaluator receipt missing")
    receipt = json.loads(receipt_path.read_text())
    digest = sha256_file(archive_path)
    if (receipt.get("sha256") != digest or receipt.get("bytes") != archive_path.stat().st_size or
        receipt.get("commit") != expected_commit or receipt.get("tree") != expected_tree or
        receipt.get("profile") != manifest["profile"] or receipt.get("files") != len(listed)):
        raise ValueError("Evaluator receipt identity mismatch")
    if rebuild:
        with tempfile.TemporaryDirectory(prefix="webrack-rebuild-") as temporary:
            rebuilt = pathlib.Path(temporary) / "evaluator.zip"
            command = [sys.executable, str(ROOT / "tools" / "package.py"), "--output", str(rebuilt)]
            if manifest["profile"] == "compact-evidence":
                command.append("--compact-evidence")
            subprocess.run(command, cwd=ROOT, check=True, capture_output=True, text=True)
            if sha256_file(rebuilt) != digest:
                raise ValueError("Independent evaluator rebuild is not byte-for-byte deterministic")
    return {"result": "PASS", "commit": expected_commit, "tree": expected_tree,
            "profile": manifest["profile"], "sha256": digest, "bytes": archive_path.stat().st_size,
            "members": len(listed), "rebuild": "byte-identical" if rebuild else "not requested"}

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=pathlib.Path)
    parser.add_argument("--rebuild", action="store_true")
    args = parser.parse_args()
    try:
        print(json.dumps(verify(args.archive, args.rebuild), indent=2))
    except Exception as error:
        print("Evaluator verification FAILED: " + str(error), file=sys.stderr)
        raise SystemExit(1)
