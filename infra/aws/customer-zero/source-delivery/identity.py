"""Check the GitHub-issued identity without logging the bearer token."""

import base64
import json
import os
from pathlib import Path
import sys
import time

from archive import sha256


def require_identity(claims, approved, workflow_sha):
    repository = approved["repository"]
    ref = approved["ref"]
    owner, name = repository.split("/")
    subject = claims.get("sub")
    subjects = (
        f"repo:{repository}:ref:{ref}",
        f"repo:{owner}@{approved['owner_id']}/{name}@{approved['repository_id']}:ref:{ref}",
    )
    expected = {
        "iss": "https://token.actions.githubusercontent.com",
        "aud": "sts.amazonaws.com",
        "repository": repository,
        "repository_id": approved["repository_id"],
        "repository_owner_id": approved["owner_id"],
        "ref": ref,
        "sha": workflow_sha,
        "event_name": "push",
        "workflow_ref": f"{repository}/.github/workflows/cloud-oidc-source-proof.yml@{ref}",
        "workflow_sha": workflow_sha,
    }
    if subject not in subjects or any(claims.get(key) != value for key, value in expected.items()):
        raise ValueError("GitHub-issued identity is outside the approved workflow scope")
    if claims.get("exp", 0) <= time.time():
        raise ValueError("GitHub-issued identity has expired")
    return subject


def require_publisher_target(approved, account, bucket, role_arn):
    configured = (account, bucket, role_arn)
    if not all(configured) or sha256(("\n".join(configured) + "\n").encode("utf-8")) != approved["publisher_target_sha256"]:
        raise ValueError("AWS publisher destination differs from the reviewed approval")


def main():
    approved = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    payload = json.load(sys.stdin)["value"].split(".")[1]
    claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    subject = require_identity(claims, approved, os.environ["GITHUB_SHA"])
    destination = [os.environ.get(name, "") for name in ("SOURCE_ACCOUNT", "SOURCE_BUCKET", "SOURCE_ROLE_ARN")]
    if any(destination):
        require_publisher_target(approved, *destination)
    else:
        print("AWS publisher is unbound. This run records GitHub identity only.")
    print(json.dumps({"subject": subject, "repository_id": claims["repository_id"],
                      "ref": claims["ref"], "workflow_sha": claims["workflow_sha"]}))


if __name__ == "__main__":
    main()
