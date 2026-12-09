import { createHostedAppBindings } from "./hosted-app-bindings.mjs";
import { createHostedAppRuntime } from "./hosted-app-runtime.mjs";
import { listenHostedAppServer } from "./hosted-app-server.mjs";

// Container entry for a hosted-application deployment (for example on
// the PAIGE Cloud preview fleet). Identical bindings to the Lambda
// entry; only the HTTP carrier differs. Configuration and secrets come
// from the deployment environment, never from the image.

const { config, ports } = createHostedAppBindings(process.env);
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
