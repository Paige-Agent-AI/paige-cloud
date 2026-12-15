import { createHostedAppBindings } from "./hosted-app-bindings.mjs";
import { createHostedAppRuntime } from "./hosted-app-runtime.mjs";
import { listenHostedAppServer } from "./hosted-app-server.mjs";

// Container entry for a hosted-application deployment (for example on
// the PAIGE Cloud preview fleet). Identical bindings to the Lambda
// entry; only the HTTP carrier differs. Configuration and secrets come
// from the deployment environment, never from the image.

const { config, ports, delivery } = createHostedAppBindings(process.env);
if (delivery) {
  // Delivery authorities are configured but this carrier mounts no delivery
  // entry: fail loudly at startup instead of silently no-oping CI deploys.
  throw new Error("Hosted delivery authorities are configured but no delivery entry is mounted on the container carrier");
}
const runtime = createHostedAppRuntime(config, ports);
const port = Number(process.env.PORT ?? 8080);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be a valid TCP port");
}
await listenHostedAppServer(runtime, port);
console.log(JSON.stringify({
  hostedAppReady: true,
  application: config.scope.application,
  environment: config.scope.environment,
  askApi: config.askApi,
  port,
}));
