# PAIGE Cloud Developer Platform clients

Use a project owner's one-hour Engineering Agent grant for the exact registered environment. In the signed-in Developer Platform, follow the Engineering Agent credential operation for that environment. Keep the returned credential in the authorized workload's secret channel.

This source distribution supports `services.catalog.read`. The catalog reports service records, entitlements and availability as returned by Accounts. Read an operation's availability and entitlement before using it. Registry changes, source submission, builds, deployment, provisioning and recovery require their own qualified operations.

## CLI

From a reviewed checkout, run with Node.js 22 or later. Inject `PAIGE_CLOUD_AGENT_CREDENTIAL` from the workload's secret channel, then pipe it to the CLI. The CLI returns the scoped catalog as JSON and exits nonzero on a denied or failed request.

```sh
printf '%s\n' "$PAIGE_CLOUD_AGENT_CREDENTIAL" |
  node developer-platform/bin/paige-cloud.mjs services list \
    --organization "$PAIGE_ORGANIZATION_ID" --project "$PAIGE_PROJECT_ID" \
    --application "$PAIGE_APPLICATION_ID" --environment "$PAIGE_ENVIRONMENT_ID"
```

In PowerShell:

```powershell
$env:PAIGE_CLOUD_AGENT_CREDENTIAL |
  node developer-platform/bin/paige-cloud.mjs services list --organization $env:PAIGE_ORGANIZATION_ID --project $env:PAIGE_PROJECT_ID --application $env:PAIGE_APPLICATION_ID --environment $env:PAIGE_ENVIRONMENT_ID
```

## Server-side JavaScript SDK

Import from the same reviewed checkout. Run this in the authorized Node.js workload.

```js
import { createPaigeCloudClient } from "./developer-platform/client.mjs";

const cloud = createPaigeCloudClient({
  engineeringAgentCredential: process.env.PAIGE_CLOUD_AGENT_CREDENTIAL
});
const catalog = await cloud.readServiceCatalog({
  organization: process.env.PAIGE_ORGANIZATION_ID,
  project: process.env.PAIGE_PROJECT_ID,
  application: process.env.PAIGE_APPLICATION_ID,
  environment: process.env.PAIGE_ENVIRONMENT_ID
});
```

Both clients call the same registered environment's HTTPS `GET /services` operation at `paigecloud.tech`. Accounts verifies the grant and current authority for each request. An expired, revoked or differently scoped credential requires the ordinary grant path. Keep credentials out of interactive command lines, browser code and diagnostic output.

Use `npm --prefix developer-platform test` to qualify the source checkout. The tests exercise the Accounts handler and grant lifecycle with synthetic identities.
