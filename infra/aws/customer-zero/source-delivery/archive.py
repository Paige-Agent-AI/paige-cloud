"""Create or independently check a byte-exact ZIP for an approved Git commit."""

import argparse
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
from zipfile import ZIP_STORED, ZipFile, ZipInfo


def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args])


def exact_archive(repo, commit, tree):
    if not all(re.fullmatch(r"[0-9a-f]{40}", oid) for oid in (commit, tree)):
        raise ValueError("expected full lowercase Git object IDs")
    if git(repo, "rev-parse", f"{commit}^{{commit}}").strip().decode() != commit:
        raise ValueError("expected a full approved commit ID")
    if git(repo, "rev-parse", f"{commit}^{{tree}}").strip().decode() != tree:
        raise ValueError("approved tree does not match the commit")

    entries = git(repo, "ls-tree", "-rz", tree).split(b"\0")[:-1]
    target = io.BytesIO()
    with ZipFile(target, "w", compression=ZIP_STORED) as archive:
        archive.comment = f"paige.cloud.source.v1 {commit}".encode("ascii")
        for entry in sorted(entries, key=lambda value: value.split(b"\t", 1)[1]):
            header, encoded_path = entry.split(b"\t", 1)
            mode, kind, object_id = header.decode().split()
            path = encoded_path.decode("utf-8")
            if kind != "blob" or mode not in ("100644", "100755"):
                raise ValueError("only regular Git files are supported by this archive contract")
            if PurePosixPath(path).as_posix() != path or ".." in path.split("/") or "\\" in path or path.startswith("/"):
                raise ValueError("unsupported archive path")
            member = ZipInfo(path, (1980, 1, 1, 0, 0, 0))
            member.create_system = 3
            member.external_attr = int(mode, 8) << 16
            archive.writestr(member, git(repo, "cat-file", "blob", object_id))
    return target.getvalue()


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def require_digest(data, expected):
    if sha256(data) != expected:
        raise ValueError("archive SHA-256 differs from the independently approved archive")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("create", "verify"))
    parser.add_argument("--repo", type=Path, default=Path.cwd())
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--archive", type=Path, required=True)
    args = parser.parse_args()
    admission = json.loads(args.manifest.read_text(encoding="utf-8"))
    content = exact_archive(args.repo, admission["commit"], admission["tree"])
    require_digest(content, admission["archive_sha256"])
    if args.operation == "create":
        with args.archive.open("xb") as file:
            file.write(content)
    else:
        require_digest(args.archive.read_bytes(), admission["archive_sha256"])
    print(json.dumps({"commit": admission["commit"], "tree": admission["tree"],
                      "archive_sha256": admission["archive_sha256"], "bytes": len(content)}))


if __name__ == "__main__":
    main()
