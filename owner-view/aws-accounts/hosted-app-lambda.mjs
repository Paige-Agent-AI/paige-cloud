import { createHostedAppBindings } from "./hosted-app-bindings.mjs";
import { createHostedAppRuntime } from "./hosted-app-runtime.mjs";
import {
  apiGatewayResponseFromFetch, headersFromFetchResponse, requestFromApiGatewayEvent,
} from "./fetch-event-adapter.mjs";

// Lambda entry for one hosted-application deployment. The function is
// configured entirely by environment (see hosted-app-bindings.mjs); the
// same artifact serves any application scope. When the AWS runtime
// offers response streaming, Ask event streams pass through unbuffered;
// otherwise the buffered object entry is exported for local proof.

const { config, ports, delivery } = createHostedAppBindings(process.env);
if (delivery) {
  // Delivery authorities are configured but this carrier mounts no delivery
  // entry: fail loudly at startup instead of silently no-oping CI deploys.
  throw new Error("Hosted delivery authorities are configured but no delivery entry is mounted on the Lambda carrier");
}
export const runtime = createHostedAppRuntime(config, ports);

const streamify = globalThis.awslambda?.streamifyResponse;
const httpResponseStream = globalThis.awslambda?.HttpResponseStream;

export const handler = streamify && httpResponseStream
  ? streamify(async (event, responseStream) => {
      const response = await runtime(requestFromApiGatewayEvent(event));
      const { headers, cookies } = headersFromFetchResponse(response);
      const stream = httpResponseStream.from(responseStream, {
        statusCode: response.status,
        headers: { ...headers, ...(cookies.length && { "set-cookie": cookies.join(", ") }) },
      });
      if (response.body) {
        const reader = response.body.getReader();
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          stream.write(part.value);
        }
      }
      stream.end();
      return stream;
    })
  : async event => {
      const request = requestFromApiGatewayEvent(event);
      // Without response streaming the buffered carrier cannot serve SSE:
      // answer 503 promptly instead of hanging until the gateway timeout.
      if (config.askApi && new URL(request.url).pathname === "/api/ask/v1/events") {
        return {
          statusCode: 503,
          headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
          isBase64Encoded: false,
          body: "",
        };
      }
      return apiGatewayResponseFromFetch(await runtime(request));
    };
