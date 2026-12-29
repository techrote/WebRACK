#!/usr/bin/env python3
"""Build a reproducible source evaluator from tracked files, excluding optional runtimes."""
import argparse
import hashlib
import json
import pathlib
import posixpath
import re
import subprocess
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent

def build(output, compact_evidence=False):
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    tree = subprocess.check_output(["git", "rev-parse", "HEAD^{tree}"], cwd=ROOT, text=True).strip()
    dirty = subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=no"], cwd=ROOT, text=True).strip()
    if dirty:
        raise SystemExit("Commit all tracked changes before packaging; evaluator source must have an exact identity.")
    records = subprocess.check_output(["git", "ls-files", "--stage", "-z"], cwd=ROOT).decode().split("\0")
    modes = {}
    for record in records:
        if not record:
            continue
        metadata, name = record.split("\t", 1)
        mode = int(metadata.split()[0], 8)
        if not name.startswith(("optional/", "dist/", ".git/")):
            parts = pathlib.PurePosixPath(name).parts
            if not parts or ".." in parts or pathlib.PurePosixPath(name).is_absolute() or "\\" in name:
                raise SystemExit("Unsafe evaluator source path: " + name)
            if mode not in (0o100644, 0o100755):
                raise SystemExit("Evaluator refuses symlinks, submodules or nonregular tracked files: " + name)
            modes[name] = mode
    files = sorted(modes)
    image_extensions = {".png", ".webp", ".jpg", ".jpeg", ".gif"}
    omitted = {name for name in files if compact_evidence and
               (name.startswith("evidence/") or name.startswith("research/binary/evidence/")) and
               pathlib.PurePosixPath(name).suffix.lower() in image_extensions}
    manifest = {"product": "WebRACK WR-001", "disposition": "Experimental / Draft / HOLD",
                "commit": commit, "tree": tree, "profile": "compact-evidence" if compact_evidence else "complete",
                "optional_runtime_included": False, "files": [], "omitted_evidence_images": []}
    image_url = lambda name: f"https://raw.githubusercontent.com/techrote/WebRACK/{commit}/{name}"
    for name in sorted(omitted):
        data = (ROOT / name).read_bytes()
        manifest["omitted_evidence_images"].append({"path": name, "bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(), "url": image_url(name)})
    def link_evidence_images(name, data):
        if not compact_evidence or not name.endswith(".md"):
            return data
        def replace(match):
            target = match.group(1)
            if "://" in target or target.startswith("#"):
                return match.group(0)
            path, separator, fragment = target.partition("#")
            resolved = posixpath.normpath(posixpath.join(posixpath.dirname(name), path))
            if resolved not in omitted:
                return match.group(0)
            return "](" + image_url(resolved) + (separator + fragment if separator else "") + ")"
        return re.sub(r"\]\(([^\s)]+)\)", replace, data.decode("utf-8")).encode("utf-8")
    def write_member(archive, name, data, mode=0o100644, original=None):
        entry = {"path": name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
        if original is not None and data != original:
            entry["source_sha256"] = hashlib.sha256(original).hexdigest()
            entry["transformation"] = "Relative links to omitted evidence images resolve to this exact source commit"
        manifest["files"].append(entry)
        info = zipfile.ZipInfo("WebRACK/" + name, (2026, 12, 11, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = mode << 16
        archive.writestr(info, data)
    output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name in files:
            if name in omitted:
                continue
            original = (ROOT / name).read_bytes()
            write_member(archive, name, link_evidence_images(name, original), modes[name], original)
        if compact_evidence:
            index = ["# Evidence images for the compact evaluator", "",
                     "The application, source, tests, documentation and raw text measurements are included locally.",
                     "Only large evidence screenshots are linked to the exact published source below. They are not needed to run WebRACK.",
                     "Markdown image links in this package are adjusted to those immutable URLs; the manifest records each transformation.",
                     "", f"Source commit: `{commit}`", f"Source tree: `{tree}`", ""]
            index.extend(f"- [{entry['path']}]({entry['url']}) — SHA-256 `{entry['sha256']}`" for entry in manifest["omitted_evidence_images"])
            write_member(archive, "EVIDENCE-IMAGES.md", ("\n".join(index) + "\n").encode())
        info = zipfile.ZipInfo("WebRACK/EVALUATOR-MANIFEST.json", (2026, 12, 11, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        archive.writestr(info, json.dumps(manifest, indent=2) + "\n")
    receipt = {"path": str(output.resolve()), "bytes": output.stat().st_size,
               "sha256": hashlib.sha256(output.read_bytes()).hexdigest(), "commit": commit, "tree": tree,
               "profile": manifest["profile"], "files": len(manifest["files"]), "linked_evidence_images": len(omitted)}
    output.with_suffix(".json").write_text(json.dumps(receipt, indent=2) + "\n")
    print(json.dumps(receipt, indent=2))

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=pathlib.Path, default=ROOT / "dist" / "WebRACK-001-evaluator.zip")
    parser.add_argument("--compact-evidence", action="store_true", help="Retain all runnable code and text evidence; link large screenshots to the exact source commit")
    args = parser.parse_args()
    build(args.output, args.compact_evidence)
