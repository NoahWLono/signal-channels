// SPDX-License-Identifier: AGPL-3.0-only
import { verifier, type StorageRPC, type Issuer } from "./access.ts";
import { createOhttpGateway, createOhttpGatewayHandler } from "@hpke/ohttp";
import { createServer, type IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { readFileSync } from "node:fs";
import { b64, un64, ensure, exact, token, Failure, padded, TARGET, random } from "./wire.ts";
import { suite, endpoint, type Connection } from "./transport.ts";
import { boundedBody } from "./bounds.ts";

const LIMIT = 16384;
const MEDIA = "message/ohttp-req";
const REPLY = "message/ohttp-res";
export async function makeKeys() {
  const { kem } = suite();
  const { publicKey, privateKey } = await kem.generateKeyPair();
  return {
    issuerSeed: random(),
    pub: b64(new Uint8Array(await kem.serializePublicKey(publicKey))),
    secret: b64(new Uint8Array(await kem.serializePrivateKey(privateKey))),
  };
}
export type GatewayKeys = Awaited<ReturnType<typeof makeKeys>>;

// Validate a private key file before publishing any configuration or starting
// a verifier. JSON parse errors may contain the offending private material.
export async function loadKeys(path: string): Promise<GatewayKeys> {
  try {
    const raw = readFileSync(path);
    ensure(raw.length <= 4096);
    const keys = JSON.parse(raw.toString("utf8"));
    exact(keys, "issuerSeed pub secret");
    token(keys.issuerSeed);
    token(keys.secret);
    ensure(typeof keys.pub === "string" && keys.pub.length === 87);
    const kem = suite().kem;
    const secret = await kem.deserializePrivateKey(un64(keys.secret).buffer);
    const pub = await kem.deserializePublicKey(un64(keys.pub).buffer);
    const local = await crypto.subtle.exportKey("jwk", secret);
    const supplied = await crypto.subtle.exportKey("jwk", pub);
    ensure(local.x && local.y && local.x === supplied.x && local.y === supplied.y);
    return keys;
  } catch {
    throw Error("Invalid gateway key file. Restore the correct private configuration.");
  }
}
type Handler = (body: Uint8Array<ArrayBuffer>) => Promise<Response>;
export async function gateway(keys: GatewayKeys, dispatch: StorageRPC, provider?: Issuer) {
  const access = verifier(keys.issuerSeed, dispatch, Date.now, provider);
  const { kem, kdf, aead, encoding } = suite();
  const publicKey = await kem.deserializePublicKey(un64(keys.pub).buffer);
  const privateKey = await kem.deserializePrivateKey(un64(keys.secret).buffer);
  const g = createOhttpGateway({
    keyId: 1,
    kem,
    privateKey,
    publicKey,
    kdfAeadPairs: [{ kdf, aead }],
    encoding,
  });
  const pin = b64(await g.publicKeyConfig);
  const handle = createOhttpGatewayHandler({
    gateway: g,
    forward: async (req) => {
      let answer: unknown;
      try {
        ensure(req.url === TARGET && req.method === "POST");
        const command = await req.json();
        answer = await access.process(command);
      } catch (e) {
        answer = {
          error:
            e instanceof Failure ? e.message : e instanceof SyntaxError ? "INVALID" : "UNAVAILABLE",
        };
      }
      return new Response(padded(answer), { headers: { "Content-Type": "application/json" } });
    },
  });
  const call: Handler = (body) =>
    handle(new Request(TARGET, { method: "POST", headers: { "Content-Type": MEDIA }, body }));
  return { pin, issuer: access.issuer, call };
}
// A relay only sends a fresh request with fixed headers to one configured origin.
export function forwardTo(destination: string): Handler {
  const url = endpoint(destination);
  return (body) =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": MEDIA, Accept: REPLY },
      body,
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
}
async function requestBody(req: IncomingMessage) {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    ensure(size <= LIMIT);
    chunks.push(chunk);
  }
  ensure(size >= 32);
  return new Uint8Array(Buffer.concat(chunks));
}
// Rate limit on the ingress only. Nothing is persisted or forwarded.
class Budget {
  buckets = new Map<string, { start: number; used: number }>();
  sweep(now = Date.now()) {
    for (const [ip, b] of this.buckets) if (now - b.start >= 60000) this.buckets.delete(ip);
  }
  allow(ip: string) {
    const now = Date.now();
    let bucket = this.buckets.get(ip);
    if (!bucket || now - bucket.start >= 60000) {
      if (this.buckets.size >= 50000) this.buckets.delete(this.buckets.keys().next().value!);
      bucket = { start: now, used: 0 };
      this.buckets.set(ip, bucket);
    }
    return ++bucket.used <= 300;
  }
}
const files = new Map(
  Object.entries({
    "/": "text/html; charset=utf-8",
    "/index.html": "text/html; charset=utf-8",
    "/app.js": "application/javascript",
    "/app.css": "text/css",
    "/mark.svg": "image/svg+xml",
    "/icon-192.png": "image/png",
    "/icon-512.png": "image/png",
    "/sw.js": "application/javascript",
    "/manifest.webmanifest": "application/manifest+json",
  }),
);
type Options = {
  handler: Handler;
  ingress: boolean;
  proxy?: boolean;
  local?: Connection;
  assets?: string;
};
export function http({ handler, ingress, local, assets, proxy = false }: Options) {
  const budget = new Budget();
  let active = 0;
  const server = createServer(
    { maxHeaderSize: 8192, headersTimeout: 10000, requestTimeout: 20000 },
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("X-Frame-Options", "DENY");
      const finish = (status: number) => {
        res.writeHead(status);
        res.end();
      };
      const path = req.url || "";
      try {
        if (req.method === "GET" && path === "/healthz") return finish(204);
        if (assets && req.method === "GET") {
          if (path === "/config.json" && local) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify(local));
            return;
          }
          const type = files.get(path);
          if (!type) return finish(404);
          const data = readFileSync(assets + (path === "/" ? "/index.html" : path));
          res.writeHead(200, {
            "Content-Type": type,
            "Content-Security-Policy": "frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
          });
          res.end(data);
          return;
        }
        if (path !== "/ohttp") return finish(404);
        if (ingress) {
          res.setHeader("Access-Control-Allow-Origin", "*");
          res.setHeader("Access-Control-Allow-Methods", "POST");
          res.setHeader("Access-Control-Allow-Headers", "Content-Type");
          res.setHeader("Access-Control-Max-Age", "600");
          if (req.method === "OPTIONS") return finish(204);
        }
        if (req.method !== "POST" || req.headers["content-type"] !== MEDIA) return finish(415);
        if (Number(req.headers["content-length"]) > LIMIT) return finish(413);
        if (ingress) {
          // Only opt in behind a loopback reverse proxy that OVERWRITES this header.
          let peer = req.socket.remoteAddress || "unknown";
          if (proxy) {
            const address = req.headers["x-channels-peer"];
            if (peer !== "127.0.0.1" || typeof address !== "string" || !isIP(address))
              return finish(400);
            peer = address;
          }
          if (!budget.allow(peer)) {
            res.setHeader("Retry-After", "60");
            return finish(429);
          }
        }
        if (active >= 256) return finish(503);
        active++;
        try {
          const result = await handler(await requestBody(req));
          if (result.status !== 200 || result.headers.get("content-type") !== REPLY) {
            await result.body?.cancel();
            return finish(result.status === 400 ? 400 : 502);
          }
          const bytes = await boundedBody(result);
          res.writeHead(200, { "Content-Type": REPLY });
          res.end(bytes);
        } finally {
          active--;
        }
      } catch {
        if (!res.headersSent) finish(400);
        else res.destroy();
      }
    },
  );
  const cleanup = setInterval(() => budget.sweep(), 30000);
  cleanup.unref();
  server.once("close", () => clearInterval(cleanup));
  server.maxConnections = 2048;
  server.setTimeout(30000, (s) => s.destroy());
  return server;
}
