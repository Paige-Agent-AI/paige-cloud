import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import time
import unittest
from zipfile import ZipFile

from archive import exact_archive, git, require_digest, sha256
from identity import require_identity, require_publisher_target


APPROVED = json.loads(Path(__file__).with_name("approved.json").read_text(encoding="utf-8"))


class ArchiveTest(unittest.TestCase):
    def test_raw_git_bytes_and_independent_admission(self):
        with TemporaryDirectory() as directory:
            repo = Path(directory)
            git(repo, "init", "-q")
            (repo / ".gitattributes").write_bytes(b"*.txt text eol=crlf\n")
            (repo / "sample.txt").write_bytes(b"one\ntwo\n")
            git(repo, "-c", "core.autocrlf=false", "add", ".")
            commit_args = ("-c", "user.name=Archive Test", "-c", "user.email=archive@example.invalid",
                           "commit", "--no-gpg-sign", "-qm")
            git(repo, *commit_args, "approved")
            commit = git(repo, "rev-parse", "HEAD").strip().decode()
            tree = git(repo, "rev-parse", "HEAD^{tree}").strip().decode()
            package = exact_archive(repo, commit, tree)
            self.assertEqual(package, exact_archive(repo, commit, tree))
            with ZipFile(io.BytesIO(package)) as archive:
                self.assertEqual(archive.read("sample.txt"), b"one\ntwo\n")
            require_digest(package, sha256(package))
            with self.assertRaisesRegex(ValueError, "archive SHA-256"):
                require_digest(package + b"modified", sha256(package))
            git(repo, *commit_args, "unapproved commit", "--allow-empty")
            other = git(repo, "rev-parse", "HEAD").strip().decode()
            with self.assertRaisesRegex(ValueError, "archive SHA-256"):
                require_digest(exact_archive(repo, other, tree), sha256(package))
            with self.assertRaisesRegex(ValueError, "approved tree"):
                exact_archive(repo, commit, "0" * 40)


class IdentityTest(unittest.TestCase):
    def test_publisher_values_cannot_redirect_the_workflow(self):
        original = ("123456789012", "approved-bucket", "arn:aws:iam::123456789012:role/approved")
        proof = {"publisher_target_sha256": sha256(("\n".join(original) + "\n").encode())}
        require_publisher_target(proof, *original)
        with self.assertRaisesRegex(ValueError, "publisher destination"):
            require_publisher_target(proof, original[0], "", original[2])
        with self.assertRaisesRegex(ValueError, "publisher destination"):
            require_publisher_target(proof, "999999999999", "other-bucket", "arn:aws:iam::999999999999:role/other")

    def test_only_the_expected_runner_identity_admits(self):
        sha = "a" * 40
        repo = APPROVED["repository"]
        ref = APPROVED["ref"]
        subject = f"repo:{repo}:ref:{ref}"
        claims = {
            "iss": "https://token.actions.githubusercontent.com", "aud": "sts.amazonaws.com",
            "repository": repo, "repository_id": APPROVED["repository_id"],
            "repository_owner_id": APPROVED["owner_id"], "ref": ref, "sha": sha,
            "event_name": "push",
            "workflow_ref": f"{repo}/.github/workflows/cloud-oidc-source-proof.yml@{ref}",
            "workflow_sha": sha, "sub": subject, "exp": time.time() + 60,
        }
        self.assertEqual(require_identity(claims, APPROVED, sha), subject)
        owner, name = repo.split("/")
        immutable = f"repo:{owner}@{APPROVED['owner_id']}/{name}@{APPROVED['repository_id']}:ref:{ref}"
        self.assertEqual(require_identity(dict(claims, sub=immutable), APPROVED, sha), immutable)
        rejects = {
            "repository": "Paige-Agent-AI/paige-folio",
            "repository_id": "1",
            "ref": "refs/heads/main",
            "event_name": "pull_request",
            "sha": "b" * 40,
            "workflow_sha": "c" * 40,
            "sub": "repo:Paige-Agent-AI/paige-cloud:pull_request",
            "aud": "different-audience",
            "exp": 1,
        }
        for field, value in rejects.items():
            with self.subTest(field=field), self.assertRaises(ValueError):
                require_identity({**claims, field: value}, APPROVED, sha)
