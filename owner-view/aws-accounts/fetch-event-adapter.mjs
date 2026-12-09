import { Buffer } from "node:buffer";

// Generic HTTP API binding between gateway events and the Fetch-style
// hosted-application runtime. The runtime itself never knows which
// gateway invoked it. Response streaming (Server-Sent Events) is served
// by the streaming Lambda entry or the Node container server, both of
// which reuse these header conversions.

export function requestFromApiGatewayEvent(event) {
  const method = event?.requestContext?.http?.method ?? event?.httpMethod ?? "GET";
  const path = event?.rawPath ?? event?.path ?? "/";
  const host = event?.headers?.host ?? event?.headers?.Host ?? "localhost";
  const url = new URL(`https://${host}${path.startsWith("/") ? path : "/" + path}`);
  const query = event?.rawQueryString;
  if (typeof query === "string" && query) url.search = "?" + query;
  else {
    const multi = event?.multiValueQueryStringParameters;
    const single = event?.queryStringParameters;
    const entries = multi && Object.keys(multi).length
      ? Object.entries(multi).flatMap(([key, values]) => (values ?? []).map(value => [key, value]))
      : Object.entries(single ?? {}).filter(([, value]) => value !== undefined);
    for (const [key, value] of entries) url.searchParams.append(key, value);
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(event?.headers ?? {})) {
    if (value !== undefined) headers.append(name, value);
  }
  if (!headers.has("cookie") && Array.isArray(event?.cookies) && event.cookies.length) {
    headers.set("cookie", event.cookies.join("; "));
  }
  const hasBody = typeof event?.body === "string" && event.body.length > 0;
  const body = hasBody
    ? (event.isBase64Encoded ? Buffer.from(event.body, "base64") : Buffer.from(event.body, "utf8"))
    : null;
  return new Request(url, { method, headers, ...(body && !["GET", "HEAD"].includes(method) && { body, duplex: "half" }) });
}

export function headersFromFetchResponse(response) {
  const headers = {};
  const cookies = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie() : [];
  response.headers.forEach((value, name) => {
    if (name.toLowerCase() === "set-cookie") return;
    headers[name] = headers[name] ? `${headers[name]}, ${value}` : value;
  });
  return { headers, cookies };
}

export async function apiGatewayResponseFromFetch(response) {
  const { headers, cookies } = headersFromFetchResponse(response);
  const bytes = response.body ? new Uint8Array(await response.arrayBuffer()) : new Uint8Array();
  const text = new TextDecoder("utf-8", { fatal: true });
  let bodyText = null;
  try {
    bodyText = text.decode(bytes);
  } catch {
    bodyText = null;
  }
  return {
    statusCode: response.status,
    headers,
    ...(cookies.length && { cookies }),
    isBase64Encoded: bodyText === null,
    body: bodyText ?? Buffer.from(bytes).toString("base64"),
  };
}
