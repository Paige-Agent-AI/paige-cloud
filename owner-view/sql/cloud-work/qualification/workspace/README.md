# Original Workspace Work qualification

The admission candidate preserves the original durable Work factory and uses one
scope-first operation lock for creation, claim, and replay. The recovery candidate
resolves an existing operation and applies the same original Accounts authority
before projecting its Work ID, original marked version, and attempt.

| Source | SHA-256 |
| --- | --- |
| `run-workspace-operation.candidate.sql` | `ea672916b156eb05d606632b35deac38d86491b8ed353970e118a76e98e6500a` |
| `read-workspace-operation-recovery.candidate.sql` | `da80d74eece4dffe0ae9fce4ad7516f3bb534fcef6f2612b9c7a3084227d8e45` |

The original Work and Workspace owners verified 15 admission, six native recovery
and two adapter composition controls with PostgreSQL 16.14 in an earlier isolated
qualification. The [original qualification record](https://linear.app/paigeagentai/issue/ANT-186#comment-3d73f792-03d1-453c-bdbf-d0508a9dc359)
contains the fixture provenance and scope of that evidence.

An authenticated mount requires the original Accounts/Trust authority and
reservation port, a qualified Compute carrier and sender, and independent
observations for physical exit, cleanup and consumption. Use the original
protected release pathway to bind those prerequisites. This directory contains
SQL candidates for exact-source review.
