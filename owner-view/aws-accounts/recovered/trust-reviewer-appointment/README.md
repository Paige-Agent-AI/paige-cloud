# Recovered Trust reviewer appointment protocol

**Recovered:** 2026-12-15 from authorized Cloud custody.

**Custody location:** `C:/Users/tonig/.codex/visualizations/2026/11/20/01a1fa23-e13f-7e60-a382-d0184fac7bf9/cloud-trust-appointment-candidate/`

**Hashes match the ANT-147 custody record exactly:**

| File | SHA-256 |
|---|---|
| `source-reviewer-appointment.mjs` | `c966215c1b0b9634a7ada6ff0cc1517c0a14dcd642c91864f31b85aa01b9f137` |
| `source-reviewer-appointment-runtime.mjs` | `be70bda6417fbb77635dbb961f7cbbb721a102a2efbc76eddf3809667535cf7d` |
| `source-reviewer-appointment.test.mjs` | `cf91c624f54bf066045cffb7673fc332732d5160f6f5a5c36100d7c8b2ca8a5b` |
| `trust-reviewer-appointment.native.test.mjs` | `9c3c7469f30bf5da4b61db49c148eee25dd592c9a3e672995b75e7fa8eecfa00` |
| `trust-reviewer-appointment.fixture.sql` | `e867a4f7376272472b9b379f84bc1238ebffb497fcd9f710eb549f79b48f23c3` |
| `trust-reviewer-appointment.sql` | `23b49f0747401b0c8b4457fe76aaf865241e776fee14c998ed0768f1356849f7` |

**Purpose:** the original signed-in owner appointment of a reviewer delegation: provider-subject crosswalk, dedicated SQL identities, revocation and restoration, denial of self-appointment, foreign scope, stale retry and mixed agent credentials. The appointment SQL is a separate migration and is not part of the active Accounts migration ledger in this repository.

**Relation to the current commissioned seats:** the two commissioned reviewer seats use GitHub Actions OIDC federation to PAIGE-owned IAM roles. This recovered protocol is the original general reviewer-enrollment path retained for custody and review. It is not applied by any current deployment and no migration was executed.

**Test:** `node --test source-reviewer-appointment.test.mjs` (source-level; the native test requires a disposable PostgreSQL instance).
