// SPDX-License-Identifier: AGPL-3.0-only
import { reader } from "./access.ts";
import { DhkemP256HkdfSha256, HkdfSha256, Aes256Gcm } from "@hpke/core";
import { createOhttpClient, createStandardEncoding, ohttpFetch } from "@hpke/ohttp";
import { ensure, exact, un64, padded, TARGET, Failure } from "./wire.ts";

export type Connection = { relay: string; pin: string; issuer: string };
export const suite = () => ({
  kem: new DhkemP256HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Aes256Gcm(),
  encoding: createStandardEncoding(),
});
export function endpoint(url: string) {
  ensure(typeof url === "string" && url.length < 1024);
  const u = new URL(url);
  ensure(
    (u.protocol === "https:" ||
      (u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname))) &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      u.href === url &&
      u.href === u.origin + "/ohttp" &&
      u.pathname === "/ohttp",
    "CONFIG",
  );
  return u;
}
// Keep this allow-list in the build path as well. Loading the gateway's
// private JSON here must never place private material in shipped assets.
export function validateConnection(connection: Connection) {
  exact(connection, "relay pin issuer");
  const url = endpoint(connection.relay);
  ensure(typeof connection.pin === "string" && connection.pin.length < 256, "CONFIG");
  ensure(
    typeof connection.issuer === "string" &&
      connection.issuer.length <= 512 &&
      un64(connection.issuer).length === 224,
    "CONFIG",
  );
  // v1 carries one RFC 9458 key configuration with a fixed suite.
  const pin = un64(connection.pin);
  ensure(
    pin.length === 76 &&
      [0, 74, 1, 0, 16, 4].every((v, i) => pin[i] === v) &&
      [0, 4, 0, 1, 0, 2].every((v, i) => pin[70 + i] === v),
    "CONFIG",
  );
  return { url, pin };
}
export function connect(connection: Connection) {
  const { url, pin } = validateConnection(connection);
  const client = createOhttpClient({ ...suite(), keyConfig: pin, relayUrl: url });
  const inflight = new Set<AbortController>();
  const send = reader(connection.issuer, async (req) => {
    const ctrl = new AbortController();
    inflight.add(ctrl);
    const timeout = setTimeout(() => ctrl.abort(), 20000);
    try {
      const r = await ohttpFetch(client, TARGET, {
        method: "POST",
        body: padded(req),
        signal: ctrl.signal,
      });
      ensure(r.ok, "NETWORK");
      const data = await r.json();
      if (typeof data?.error === "string") throw new Failure(data.error);
      ensure(data && typeof data === "object");
      return data;
    } catch (e) {
      if (e instanceof Failure) throw e;
      throw new Failure("NETWORK");
    } finally {
      clearTimeout(timeout);
      inflight.delete(ctrl);
    }
  });
  const clear = send.clear;
  send.clear = () => {
    clear();
    for (const request of inflight) request.abort();
  };
  return send;
}
