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

const { config, ports } = createHostedAppBindings(process.env);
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
  : async event => apiGatewayResponseFromFetch(await runtime(requestFromApiGatewayEvent(event)));
