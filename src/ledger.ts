// SPDX-License-Identifier: AGPL-3.0-only
// Private service link for multi-host deployments. Never expose the ledger
// at the public ingress. Every gateway validates presentations locally.
import { Agent, createServer, request } from "node:https";
import { readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import type { TLSSocket } from "node:tls";
import { ensure, exact, Failure, withoutBody, type Answer } from "./wire.ts";
import { VERIFIED, type StorageRPC, type StorageCall } from "./access.ts";

const route = "/v1/ledger";
type TLS = { ca: Buffer; key: Buffer; cert: Buffer };
export function credentials(): TLS {
  const { TLS_CA_FILE: ca, TLS_CERT_FILE: cert, TLS_KEY_FILE: key } = process.env;
  ensure(ca && cert && key, "Set the private CA, certificate and key files");
  return { ca: readFileSync(ca), cert: readFileSync(cert), key: readFileSync(key) };
}
async function readBounded(msg: IncomingMessage, max: number) {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const part of msg) {
    length += part.length;
    ensure(length <= max);
    chunks.push(part);
  }
  ensure(msg.complete && length > 0);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
export function ledger(tls: TLS, allowed: string, dispatch: StorageRPC) {
  const pins = new Set(allowed.split(",").map((x) => x.trim().toLowerCase()));
  ensure(
    pins.size > 0 && Array.from(pins).every((x) => /^[a-f0-9]{64}$/.test(x)),
    "Set LEDGER_CLIENTS to SHA-256 certificate fingerprints",
  );
  let active = 0;
  const server = createServer(
    {
      ...tls,
      requestCert: true,
      rejectUnauthorized: true,
      minVersion: "TLSv1.3",
      maxHeaderSize: 4096,
      headersTimeout: 5000,
      requestTimeout: 10000,
    },
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const socket = req.socket as TLSSocket;
      const pin = socket.getPeerCertificate().fingerprint256?.replaceAll(":", "").toLowerCase();
      if (!socket.authorized || !pin || !pins.has(pin)) {
        res.writeHead(403);
        res.end();
        return;
      }
      if (
        req.url !== route ||
        req.method !== "POST" ||
        req.headers["content-type"] !== "application/json"
      ) {
        res.writeHead(404);
        res.end();
        return;
      }
      if (active >= 512) {
        res.writeHead(503);
        res.end();
        return;
      }
      active++;
      try {
        let q: StorageCall = await readBounded(req, 16384);
        // The peer is an authorized verifier. Internal read requests carry
        // neither a subscriber ticket nor the randomized proof.
        if (q.op === "cleared") {
          exact(q, "op key from");
          q = { ...q, verified: VERIFIED };
        }
        ensure(q.op !== "read");
        const result = await dispatch(q);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result));
      } catch (e) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: e instanceof Failure ? e.message : "UNAVAILABLE" }));
      } finally {
        active--;
      }
    },
  );
  server.maxConnections = 4096;
  server.setTimeout(20000, (s) => s.destroy());
  return server;
}

// Coalesce only already-authorized requests for the same signed page.
// No authorization decision, ticket, failure or plaintext is cached.
export function cachePages(call: StorageRPC, now = Date.now): StorageRPC {
  type Entry = { until: number; size: number; answer: Answer; timer: NodeJS.Timeout };
  const cache = new Map<string, Entry>();
  const pending = new Map<string, Promise<Answer>>();
  let used = 0;
  const remove = (key: string) => {
    const entry = cache.get(key);
    if (entry) {
      clearTimeout(entry.timer);
      used -= entry.size;
      cache.delete(key);
    }
  };
  return async (q) => {
    if (q.op !== "cleared") {
      const reply = await call(q);
      if (q.op === "publish") {
        // Only writes on this worker can invalidate immediately. Other
        // workers serve complete signed prefixes for at most two seconds.
        const prefix = q.key + "/";
        for (const k of cache.keys()) if (k.startsWith(prefix)) remove(k);
      }
      return reply;
    }
    ensure(q.verified === VERIFIED, "AUTH");
    const name = q.key + "/" + q.from;
    const hit = cache.get(name);
    const start = now();
    if (hit && hit.until > start) return hit.answer;
    if (hit) remove(name);
    const waiting = pending.get(name);
    if (waiting) return waiting;
    if (pending.size >= 256) throw new Failure("UNAVAILABLE");
    const work = call(q)
      .then((page) => {
        ensure("events" in page, "UNAVAILABLE");
        // A deadline can pass on the private network after the database
        // read. Strip the attachment before any waiting caller receives it.
        const received = now();
        const answer = {
          head: page.head,
          events: page.events.map((event) =>
            event.expiry && event.expiry.until <= received ? withoutBody(event) : event,
          ),
        };
        const size = Buffer.byteLength(JSON.stringify(answer)) + 128;
        const until = Math.min(
          start + 2000,
          ...answer.events.map((e) => (e.expiry?.data ? e.expiry.until : Infinity)),
        );
        if (until > received && size <= 400000) {
          while (cache.size >= 4096 || used + size > 32 * 1024 * 1024)
            remove(cache.keys().next().value!);
          // Forget idle entries too. The absolute check on every hit still
          // applies if the event loop or the expiry timer has been delayed.
          const timer = setTimeout(() => remove(name), Math.min(until - received, 2000));
          timer.unref();
          cache.set(name, { size, answer, until, timer });
          used += size;
        }
        return answer;
      })
      .finally(() => pending.delete(name));
    pending.set(name, work);
    return work;
  };
}
export function remoteLedger(endpoint: string, tls: TLS) {
  const url = URL.parse(endpoint);
  ensure(
    url &&
      url.protocol === "https:" &&
      url.pathname === route &&
      url.href === url.origin + route &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.search &&
      url.href === endpoint,
    "Invalid ledger URL",
  );
  const agent = new Agent({
    keepAlive: true,
    maxSockets: 64,
    maxFreeSockets: 16,
    timeout: 12000,
    maxCachedSessions: 0,
    ...tls,
    rejectUnauthorized: true,
    minVersion: "TLSv1.3",
  });
  const send: StorageRPC = async (q) => {
    ensure(q.op !== "read" && (q.op !== "cleared" || q.verified === VERIFIED), "AUTH");
    const body = JSON.stringify(q);
    const incoming = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = request(
        url,
        {
          method: "POST",
          agent,
          signal: AbortSignal.timeout(10000),
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
          },
        },
        resolve,
      );
      req.once("error", reject);
      req.end(body);
    });
    if (incoming.statusCode !== 200 || incoming.headers["content-type"] !== "application/json") {
      incoming.destroy();
      throw new Failure("UNAVAILABLE");
    }
    const response = await readBounded(incoming, 400000);
    if (typeof response?.error === "string") throw new Failure(response.error);
    ensure(response && typeof response === "object", "UNAVAILABLE");
    return response;
  };
  return { dispatch: cachePages(send), close: () => agent.destroy() };
}
