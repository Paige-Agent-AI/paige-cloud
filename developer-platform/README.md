# PAIGE Cloud Developer Platform clients

Use a current PAIGE Cloud Engineering Agent credential for the exact registered environment. After confirming your email and signing in, create your organization, project and app in Mission Control. Renewable Agent credential issuance has its own admission requirements. During the public signup rollout, these clients can read the catalog with an existing eligible grant. Keep the credential in the authorized workload's secret channel.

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

For an admitted renewable connection, set `PAIGE_CLOUD_CONNECTION_ID` and `PAIGE_CLOUD_KEY_FILE` in the workload, unset `PAIGE_CLOUD_AGENT_CREDENTIAL`, and run the same command without a pipe. The key file is read from the workload only. The CLI exchanges a signed assertion for a short-lived credential and uses that credential for the catalog read. On denial, check the connection status, exact registered scope, and workload clock.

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

Both clients call the same registered environment's HTTPS `GET /services` operation at `paigecloud.tech`. Accounts verifies the grant and current authority for each request. An expired, revoked or differently scoped credential is denied. Keep credentials out of interactive command lines, browser code and diagnostic output.

## Browser account-session SDK

Import `createPaigeCloudAccountClient` from `@paige-cloud/developer-platform/account-session` in an application running on `https://paigecloud.tech`. Sign in using the ordinary Cloud flow. The client uses the existing browser session and never returns or accepts its cookie or an Agent credential.

Use `readCapabilities()` for the v1 operation reference, then `listProjects(organization)` and `listApplications({ organization, project })` to select registered scope. Pass its four IDs to `readRepositoryBinding(scope)` or `readServiceCatalog(scope)`. A null repository binding means no current registered binding was returned. It does not establish the GitHub installation's health or grant access to a repository. Catalog entries describe the service and its current evidence, availability and entitlement.

A 401 requires normal sign-in. A 404 means the requested resource was unavailable in the current scope. A network failure can be retried by the caller as a fresh read. This client performs only GET requests and does not automatically retry.

## MCP

From the reviewed checkout, install the locked dependencies with `npm --prefix developer-platform/mcp ci --omit=dev --ignore-scripts`. Configure the MCP host to launch Node.js with the absolute path to `developer-platform/mcp/stdio.mjs`.

Supply the four scope variables used above. For a renewable connection, configure `PAIGE_CLOUD_CONNECTION_ID` and `PAIGE_CLOUD_KEY_FILE` after the environment owner approves the descriptor and Cloud admits the connection. The host renews independently with the same key after expiry or restart. For an existing temporary grant, supply `PAIGE_CLOUD_AGENT_CREDENTIAL` alone through the host's protected environment injection. Use a distinct process per authorized environment. The host can call `read_service_catalog` with empty arguments. The tool uses the same SDK and Accounts operation, rechecks current authority on every call, and returns the catalog with its original availability and entitlement fields.

Run this transport in a supported customer-controlled process or CI host. It runs on standard input and output. Hosted HTTP MCP and its client authentication require separate qualification.

Use `npm --prefix developer-platform test` to qualify the source checkout. The tests exercise the Accounts handler with synthetic identities, including continuity of an existing grant after public signup opens and denial of new temporary issuance.

### Read one service's status

Use the same scope and credential as the catalog read. In the CLI, replace `services list` with `services show` and add `--service cloud.object-storage`. In MCP, call `read_service_status` with `{"serviceId":"cloud.object-storage"}`. In the SDK, call `readCloudServiceStatus(() => cloud.readServiceCatalog(scope), "cloud.object-storage", scope)` using a scoped catalog reader.

Each form fetches the original environment catalog and projects one entry as `paige.cloud.environment-service-status.v1`. Entitlement, operational availability and recorded evidence remain the values returned by Accounts. An unverified entry stays unverified. If the service is absent from the catalog, the status read reports that it is not listed.

## Renewable Agent SDK

Use the renewable client after your Cloud environment offers connection approval and current admission. In the workload, load its Ed25519 private key from its protected secret store. Store the public connection ID with the workload configuration so it stays the same across restarts.

```js
import { createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRenewablePaigeCloudClient } from "./developer-platform/renewable-connection.mjs";

const cloud = createRenewablePaigeCloudClient({
  connectionId: process.env.PAIGE_CLOUD_CONNECTION_ID,
  privateKey: createPrivateKey(readFileSync(process.env.PAIGE_CLOUD_KEY_FILE)),
  environment: {
    organization: process.env.PAIGE_ORGANIZATION_ID,
    project: process.env.PAIGE_PROJECT_ID,
    application: process.env.PAIGE_APPLICATION_ID,
    environment: process.env.PAIGE_ENVIRONMENT_ID
  }
});
```

On first connection, share only `JSON.stringify(cloud.approval)` with the environment owner. They approve it in **Security & access → Renewable connections**. Once Cloud admits the connection, `await cloud.readServiceCatalog()` renews as needed. Reuse the same connection ID and private key after restart. The credential stays in process memory, and Cloud checks current authority on every read. To stop access, revoke the connection in the same workbench.

Keep the workload clock synchronized. If Cloud denies renewal, check the connection status, registered environment and workload time. Cloud uses the same denial for several conditions, including withdrawn access and an invalid or mistimed proof.
