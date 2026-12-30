// SPDX-License-Identifier: AGPL-3.0-only
// Values that are signed are reconstructed in a fixed field order. Only
// ASCII, canonical base64url and bounded integer fields go on the relay.
export const CAP = 5_000_000;
export const PAGE = 24;
export const MAX_INDEX = 0xfffffffe;
export const MAX_CIPHER = 12288;
export const WINDOW = 600_000;
export const MAX_TIMER = 90 * 86_400;
export const MIN_TIMER = 60;
export const TARGET = "https://channels.invalid/v1";
export const GENESIS = "A".repeat(43);
export const utf = (s: string) => new TextEncoder().encode(s);
export const text = (b: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(b);
export function b64(bytes: Uint8Array) {
  // Modern browsers have native URL-safe conversion. Node 24 provides
  // Buffer instead. The fallback also supports older embedded byte arrays.
  const native = (
    bytes as Uint8Array & {
      toBase64?: (options: { alphabet: "base64url"; omitPadding: true }) => string;
    }
  ).toBase64;
  if (native) return native.call(bytes, { alphabet: "base64url", omitPadding: true });
  if (typeof Buffer !== "undefined")
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64url");
  let value = "";
  for (let i = 0; i < bytes.length; i += 8192)
    value += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(value).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
export function un64(s: string) {
  ensure(typeof s === "string" && s.length % 4 !== 1 && /^[A-Za-z0-9_-]+$/.test(s));
  let bytes: Uint8Array<ArrayBuffer>;
  const native = (
    Uint8Array as typeof Uint8Array & {
      fromBase64?: (input: string, options: { alphabet: "base64url" }) => Uint8Array<ArrayBuffer>;
    }
  ).fromBase64;
  if (native) bytes = native(s, { alphabet: "base64url" });
  // The backing ArrayBuffer is passed to Web Crypto. Never return a view
  // over Node's pooled memory, even when the byte ranges themselves match.
  else if (typeof Buffer !== "undefined") bytes = new Uint8Array(Buffer.from(s, "base64url"));
  else {
    const raw = atob(s.replaceAll("-", "+").replaceAll("_", "/"));
    bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  }
  ensure(b64(bytes) === s);
  return bytes;
}
export const random = (n = 32) => b64(crypto.getRandomValues(new Uint8Array(n)));
export const hash = async (s: string) =>
  b64(new Uint8Array(await crypto.subtle.digest("SHA-256", utf(s))));
export class Failure extends Error {
  constructor(code: string) {
    super(code);
    this.name = "Failure";
  }
}
export function ensure(test: unknown, code = "INVALID"): asserts test {
  if (!test) throw new Failure(code);
}
export function exact(o: unknown, keys: string) {
  ensure(o && typeof o === "object" && Object.getPrototypeOf(o) === Object.prototype);
  const a = keys.split(" ");
  ensure(Object.keys(o).length === a.length && a.every((k) => Object.hasOwn(o, k)));
}
export function token(s: unknown): asserts s is string {
  ensure(typeof s === "string" && s.length === 43 && un64(s).length === 32);
}
export function index(i: unknown): asserts i is number {
  ensure(typeof i === "number" && Number.isSafeInteger(i) && i >= 0 && i <= MAX_INDEX);
}
// Only the attachment is removable. The signed header preserves the chain
// and the libsignal iteration for subscribers returning after expiration.
export type Expiring = { until: number; digest: string; data: string | null };
export type Event = {
  n: number;
  prev: string;
  cipher: string;
  stop: boolean;
  sig: string;
  expiry?: Expiring;
};
export type Create = { op: "create"; key: string; grant: string; admin: string; sig: string };
export type Join = {
  op: "join";
  key: string;
  grant: string;
  pass: string;
  at: number;
  from: number;
};
export type Read = { op: "read"; key: string; pass: string; from: number };
export type Leave = { op: "leave"; key: string; pass: string };
export type Stats = { op: "stats"; key: string; pass: string };
export type Publish = { op: "publish"; key: string; event: Event };
export type Rotate = { op: "rotate"; key: string; previous: string; grant: string; sig: string };
export type Command = Create | Join | Read | Leave | Stats | Publish | Rotate;
export type Page = { head: number; events: Event[] };
export type Answer = { ok: true } | Page | { count: number; head: number };
export type RPC = (msg: Command) => Promise<Answer>;
export function signed(q: Create | Publish | Rotate) {
  switch (q.op) {
    case "create":
      return JSON.stringify(["channels.1.create", q.key, q.grant, q.admin]);
    case "rotate":
      return JSON.stringify(["channels.1.rotate", q.key, q.previous, q.grant]);
    case "publish": {
      const { n, prev, cipher, stop, expiry } = q.event;
      if (expiry)
        return JSON.stringify([
          "channels.1.timed",
          q.key,
          n,
          prev,
          cipher,
          stop,
          expiry.until,
          expiry.digest,
        ]);
      return JSON.stringify(["channels.1.post", q.key, n, prev, cipher, stop]);
    }
  }
}
export const curve = { name: "ECDSA", namedCurve: "P-256" };
export const algo = { name: "ECDSA", hash: "SHA-256" };
export async function verify(key: string, message: string, sig: string) {
  ensure(typeof key === "string" && key.length === 87 && key.startsWith("B"));
  ensure(typeof sig === "string" && sig.length === 86);
  const k = await crypto.subtle.importKey("raw", un64(key), curve, false, ["verify"]);
  ensure(await crypto.subtle.verify(algo, k, un64(sig), utf(message)), "AUTH");
}
export function checkEvent(e: Event) {
  exact(e, e?.expiry ? "n prev cipher stop sig expiry" : "n prev cipher stop sig");
  index(e.n);
  token(e.prev);
  ensure(
    typeof e.stop === "boolean" &&
      typeof e.cipher === "string" &&
      e.cipher.length <= MAX_CIPHER &&
      un64(e.cipher).length >= 96,
  );
  if (e.expiry) {
    ensure(e.cipher.length <= 2048);
    const { until, digest, data } = e.expiry;
    exact(e.expiry, "until digest data");
    ensure(Number.isSafeInteger(until) && until > 0 && until < 8640000000000000);
    token(digest);
    if (data !== null) {
      ensure(typeof data === "string" && data.length <= 7000);
      const bytes = un64(data).length;
      ensure(bytes >= 1040 && bytes <= 5136 && (bytes - 16) % 1024 === 0);
    }
  }
}
export async function checkPayload(e: Event, now: number) {
  if (!e.expiry) return;
  const { until, data, digest } = e.expiry;
  if (data === null) ensure(until <= now, "CLOCK");
  else ensure((await hash(data)) === digest, "AUTH");
}
export function withoutBody(e: Event): Event {
  return e.expiry?.data ? { ...e, expiry: { ...e.expiry, data: null } } : e;
}
export function padded(value: unknown, unit = 1024) {
  const s = JSON.stringify(value);
  return s + " ".repeat((unit - (utf(s).length % unit)) % unit);
}
