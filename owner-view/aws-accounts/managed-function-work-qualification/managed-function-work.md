# Managed Function execution through original Work

`managed-function-work.mjs` implements the Work callbacks consumed by Backend sender `0d4551c74936b1703e2d19136eedb0bb3232270b`. Construct it per protected Backend request. The boolean claim is preserved. The winning request carries a transient random sender proof. The original Work mark stores the proof hash and atomically consumes the right through the post-commit accessor. The handle for runtime observation is available only to the accepted accessor. Recovery reads exact retained bindings and receipts.

| Protected port | Required ownership and behavior |
| --- | --- |
| `commitInvocationMark` | The original Work writer binds authenticated actor, four-part scope, operation, input digest, unqualified function ARN and positive numeric version to one Work UUID, decimal marked version, single attempt, cutoff and private proof hash. The port returns a new claim only after commit. |
| `takeCommittedSender` | Original Work and Accounts atomically compare the committed mark and proof with the current authority and time cutoff, consume once and return the original immutable observation handle. An exception leaves the effect uncertain for observation. |
| `readAuthorizedClaim` and `authorizeCurrent` | Accounts and Work establish current authority and return only affirmative absence or the retained exact binding. The recovery-only port requires current recovery authority. Backend `0d4551c` still needs invoke authority to reach recovery from its public invoke entry point. |
| `readAuthenticatedExecution` | The independent runtime observer joins the already-consumed handle to the exact Work mark, qualified runtime version, request ID, digest, result bytes and usage receipt. The wire response can corroborate the result. |
| `commitObservedSettlement` and `readCommittedReceipt` | Work and the usage owner commit one terminal receipt under the original operation and attempt. Existing receipts are read-only and disclose only under current authority. The private observer route can reconcile an already-dispatched attempt after withdrawal, returning status only. |

The native Work writer/accessor, observer mount, deployed numeric runtime and platform authorization still need exact integration and qualification. The fixture uses synthetic persistence and providers. Run `node --test managed-function-work.test.mjs`. The optional `PAIGE_BACKEND_INVOCATION_SOURCE` path enables the interaction test with the exact Backend Git blob `858cedf836810d5a6e04214fd8a8fabb006cdb16` and a synthetic Lambda client.
