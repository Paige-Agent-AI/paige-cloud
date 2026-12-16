# Private Preview management through original Work

This adapter supplies the Work side of the `withLockedTransition` port consumed by Accounts PR #156 at `1bb9351f1b773f453470306d4617fb2015fc3efd`. The exact Accounts JavaScript decision is Git blob `042c3ecdb5859e5f94bf0725cf25e2474fae83fc`. Mount only within the original protected Accounts and Preview transition.

```js
const managePreview = createPreviewManagement(createPreviewWorkTransition(runOriginalTransaction));
```

`runOriginalTransaction` is the original protected primary transaction. It locks the current session, requester grant, original operation ID and exact unit revision, and protects recipient membership and grant eligibility for share. The callback receives the locked `authority` and `unit`, a read of the original operation, and the single `commitWorkAndUnit` transition. The single transition rechecks the cutoff, authorization and unit revision, applies share, revoke or close, registers or settles the original Work and records its immutable receipt in the same transaction. The transaction returns the result only after commit. A failure before commit rolls back unit and Work together.

The operation read returns explicit `{ state: 'absent' }` or a found immutable receipt. Reopening under current authority reconstructs the original receipt ID from the exact Work UUID, decimal marked version and attempt. A changed intent conflicts. An unknown read leaves the effect unavailable. A lost commit acknowledgment leaves the original operation recoverable using the same identifier. The customer-facing result exposes the state and receipt ID.

The existing neutral GitHub Preview Work registration and start SQL at blob `b9d2f3b31c39a2ee3d5fdf4b9fc118ebda1b210d` admits repository build Work. The current Preview unit registry uses an S3 ETag for conditional writes. A provider ETag cannot carry the Accounts session and unit lock through the same transaction. Accounts PR #156 supplies the action decision and project/recipient scope locking. The original joint writer and effective committed unit read still require their qualified native mounts. An expired or closed unit can supply retained history only when an original retained unit record and current disclosure authority are available. The customer management route stays gated while those native dependencies are unresolved.

Set `PAIGE_PREVIEW_ACCOUNTS_SOURCE` to the exact reviewed Accounts JavaScript file and run `node --test private-preview-work-transition.test.mjs`. Provider-free qualification exercises the real Accounts callback with a synthetic committed transaction. The fixture supplies no SQL, provider action or route activation.
