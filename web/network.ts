// SPDX-License-Identifier: AGPL-3.0-only
// Build-time binding for the client bundle, including the outer fetch in
// @hpke/ohttp. The library's RequestInit otherwise applies only to the inner
// request. Do not modify the global fetch or any other host application.
import { boundedBody, MAX_RESPONSE } from "../src/bounds.ts";

async function privateFetch(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, {
    ...init,
    credentials: "omit",
    referrerPolicy: "no-referrer",
    referrer: "",
    redirect: "error",
    cache: "no-store",
  });
  const url = new URL(request.url);
  const localConfig =
    request.method === "GET" &&
    url.pathname === "/config.json" &&
    ["localhost", "127.0.0.1"].includes(url.hostname) &&
    url.origin === globalThis.location.origin;
  const tunnel =
    request.method === "POST" &&
    (url.protocol === "https:" ||
      (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) &&
    url.pathname === "/ohttp" &&
    request.headers.get("content-type") === "message/ohttp-req";
  if ((!localConfig && !tunnel) || url.href !== url.origin + url.pathname)
    throw Error("Unexpected client request");
  const response = await globalThis.fetch(request);
  if (response.status !== 200) {
    void response.body?.cancel().catch(() => {});
    throw Error("Service unavailable");
  }
  const body = await boundedBody(response, localConfig ? 4096 : MAX_RESPONSE);
  return new Response(body, {
    headers: { "Content-Type": response.headers.get("content-type") || "" },
  });
}
export { privateFetch as fetch };
