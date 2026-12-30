// SPDX-License-Identifier: AGPL-3.0-only
import { begin, seal, receive, open_post } from "../engine/pkg/sender.js";
import { attach, readAttachment, validTimer } from "./disappearing.ts";
import {
  ensure,
  token,
  index,
  exact,
  utf,
  un64,
  text,
  b64,
  verify,
  algo,
  curve,
  GENESIS,
  hash,
  random,
  PAGE,
  CAP,
  checkEvent,
  checkPayload,
  withoutBody,
  signed,
  padded,
  MAX_INDEX,
  type Event,
  type Create,
  type Publish,
  type Join,
  type Leave,
  type Rotate,
  type RPC,
} from "./wire.ts";

export const CACHE = 100;
export const BODY_LIMIT = 4096;
type Chain = { id: string; record: string };
type Start = { distribution: string; from: number; tip: string };
type Writer = {
  secret: string;
  admin: string;
  grant: string;
  distribution: string;
  latest?: Start;
  timer?: number;
};
export type Post = { n: number; body: string; time: number; stop: boolean; until?: number };
export type Channel = Chain & {
  key: string;
  name: string;
  head: number;
  tip: string;
  closed: boolean;
  posts: Post[];
  pending?: Create | Publish | Join | Leave | Rotate;
  // Retain one reader checkpoint so a linked device can independently
  // verify the latest signed event, without trusting a copied text field.
  latestReceived?: { before: string; event: Event };
  writer?: Writer;
  pass?: string;
};
export type Invite = Start & { key: string; name: string; grant: string; sig: string };
export const PREFIX = "channels:1:";
const inviteData = (i: Invite) =>
  JSON.stringify(["channels.1.invite", i.key, i.name, i.grant, i.distribution, i.from, i.tip]);
export function checkName(name: string) {
  ensure(
    typeof name === "string" &&
      name.trim() === name &&
      name.length >= 1 &&
      name.length <= 64 &&
      !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(name) &&
      text(utf(name)) === name,
    "NAME",
  );
}
export function checkBody(body: string) {
  ensure(
    typeof body === "string" &&
      body.trim() &&
      utf(body).length <= BODY_LIMIT &&
      text(utf(body)) === body,
    "BODY",
  );
}
async function sign(secret: string, data: string) {
  const k = await crypto.subtle.importKey("pkcs8", un64(secret), curve, false, ["sign"]);
  return b64(new Uint8Array(await crypto.subtle.sign(algo, k, utf(data))));
}
export async function fingerprint(key: string) {
  return Array.from(un64(await hash("channels.1.fingerprint/" + key)), (b) =>
    b.toString(16).padStart(2, "0"),
  )
    .join("")
    .match(/.{8}/g)!
    .join(" ");
}
export async function create(name: string): Promise<Channel> {
  checkName(name);
  const pair = await crypto.subtle.generateKey(curve, true, ["sign", "verify"]);
  const key = b64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  const secret = b64(new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)));
  const grant = random(),
    admin = random();
  const { record, id, distribution } = JSON.parse(await begin());
  const pending: Create = {
    op: "create",
    key,
    grant: await hash(grant),
    admin: await hash(admin),
    sig: "",
  };
  pending.sig = await sign(secret, signed(pending));
  return {
    name,
    key,
    head: 0,
    tip: GENESIS,
    closed: false,
    posts: [],
    record,
    id,
    pending,
    writer: { admin, secret, grant, distribution },
  };
}
function author(c: Channel) {
  ensure(c.writer, "READ_ONLY");
  ensure(!c.closed, "CLOSED");
  ensure(!c.pending, "PENDING");
  return c.writer;
}
export function hasLatest(c: Channel) {
  const post = c.posts.at(-1);
  return Boolean(
    c.writer?.latest &&
    post &&
    post.n === c.head - 1 &&
    (!post.until || Date.now() < post.until) &&
    Date.now() - post.time < 90 * 86400000,
  );
}
export function setTimer(c: Channel, seconds: number): Channel {
  const w = author(c);
  if (seconds !== 0) validTimer(seconds);
  return purge({ ...c, writer: { ...w, timer: seconds } });
}
// Prune plaintext and every auxiliary reference, including an offline
// outbox and device-link checkpoint. Preserve the signed header for retry.
export function purge(c: Channel, now = Date.now()): Channel {
  let next = c;
  if (c.posts.some((p) => p.until && p.until <= now)) {
    const posts = c.posts.filter((p) => !p.until || p.until > now);
    next = { ...next, posts };
    if (c.writer?.latest && posts.at(-1)?.n !== c.head - 1)
      next.writer = { ...c.writer, latest: undefined };
  }
  if (c.latestReceived?.event.expiry && c.latestReceived.event.expiry.until <= now)
    next = { ...next, latestReceived: undefined };
  if (
    c.pending?.op === "publish" &&
    c.pending.event.expiry?.data &&
    c.pending.event.expiry.until <= now
  )
    next = { ...next, pending: { ...c.pending, event: withoutBody(c.pending.event) } };
  return next;
}
export async function invite(c: Channel, includeLatest = true) {
  const w = author(c);
  const start = (includeLatest && hasLatest(c) && w.latest) || {
    from: c.head,
    tip: c.tip,
    distribution: w.distribution,
  };
  const i: Invite = { ...start, key: c.key, name: c.name, grant: w.grant, sig: "" };
  i.sig = await sign(w.secret, inviteData(i));
  return PREFIX + b64(utf(JSON.stringify(i)));
}
// The invite is a secret, never an HTTP endpoint or a referrer. Parsing is local.
export async function inspect(value: string): Promise<Invite> {
  ensure(value.length < 3000 && value.startsWith(PREFIX), "INVITE");
  const i: Invite = JSON.parse(text(un64(value.slice(PREFIX.length))));
  exact(i, "key name grant distribution from tip sig");
  checkName(i.name);
  token(i.tip);
  token(i.grant);
  index(i.from);
  ensure(typeof i.distribution === "string" && i.distribution.length < 300);
  await verify(i.key, inviteData(i), i.sig);
  return i;
}
export async function follow(value: string): Promise<Channel> {
  const { key, name, distribution, from, tip, grant } = await inspect(value);
  const { record, id } = JSON.parse(await receive(un64(distribution), from));
  const pass = random();
  return {
    key,
    name,
    head: from,
    tip,
    closed: false,
    posts: [],
    id,
    record,
    pass,
    pending: { op: "join", key, pass, from, grant, at: Date.now() },
  };
}
export async function rotate(c: Channel): Promise<Channel> {
  const w = author(c);
  const grant = random();
  const pending: Rotate = {
    op: "rotate",
    key: c.key,
    grant: await hash(grant),
    previous: await hash(w.grant),
    sig: "",
  };
  pending.sig = await sign(w.secret, signed(pending));
  return { ...c, writer: { ...w, grant, latest: undefined }, pending };
}
export function leave(c: Channel): Channel {
  ensure(c.pass && !c.writer, "READ_ONLY");
  return { ...c, pending: { op: "leave", key: c.key, pass: c.pass } };
}
// Immutable preparation. Persist the new state AND outbox before transmitting.
// A retry reuses the exact ciphertext, never a second plaintext at this index.
export async function publish(c: Channel, body: string, stop = false): Promise<Channel> {
  c = purge(c);
  const w = author(c);
  checkBody(body);
  ensure(c.head < MAX_INDEX, "CLOSED");
  const post: Post = { n: c.head, body, time: Date.now(), stop };
  const { n, time } = post;
  const head = { key: c.key, prev: c.tip, n, time, stop };
  const timed = w.timer ? await attach(head, body, w.timer) : null;
  if (timed) post.until = timed.expiry.until;
  const clear = utf(padded(timed ? timed.header : { ...head, body }));
  const { cipher, record, distribution } = JSON.parse(
    await seal(un64(c.record), c.id, c.head, clear),
  );
  const event: Event = { n: c.head, prev: c.tip, cipher, stop, sig: "" };
  if (timed) event.expiry = timed.expiry;
  const pending: Publish = { op: "publish", key: c.key, event };
  checkEvent(event);
  event.sig = await sign(w.secret, signed(pending));
  return {
    ...c,
    record,
    writer: {
      ...w,
      distribution,
      latest: { from: c.head, distribution: w.distribution, tip: c.tip },
    },
    tip: await hash(signed(pending)),
    head: c.head + 1,
    posts: [...c.posts, post].slice(-CACHE),
    closed: stop,
    pending,
  };
}
export async function deliver(c: Channel, rpc: RPC): Promise<Channel | null> {
  c = purge(c);
  const q = c.pending;
  if (!q) return c;
  const result = await rpc(q.op === "join" ? { ...q, at: Date.now() } : q);
  ensure("ok" in result && result.ok === true, "INVALID");
  return q.op === "leave" ? null : purge({ ...c, pending: undefined });
}
export async function count(c: Channel, rpc: RPC) {
  ensure(c.writer);
  const r = await rpc({ op: "stats", key: c.key, pass: c.writer.admin });
  ensure(
    "count" in r &&
      Number.isSafeInteger(r.count) &&
      r.count >= 0 &&
      r.count <= CAP &&
      r.head === c.head,
    "CONFLICT",
  );
  return r.count;
}
export async function apply(c: Channel, e: Event): Promise<Channel> {
  checkEvent(e);
  ensure(!c.closed && e.n === c.head && e.prev === c.tip, "CONFLICT");
  const message = signed({ op: "publish", key: c.key, event: e });
  await verify(c.key, message, e.sig);
  await checkPayload(e, Date.now());
  const { record, data } = JSON.parse(
    await open_post(un64(c.record), c.id, c.head, un64(e.cipher)),
  );
  const p = JSON.parse(text(un64(data)));
  ensure(p.key === c.key && p.n === c.head && p.prev === c.tip && p.stop === e.stop, "CONFLICT");
  ensure(Number.isSafeInteger(p.time) && p.time >= 0 && p.time < 8640000000000000);
  if (!e.expiry) exact(p, "key prev n body time stop");
  const body = e.expiry ? await readAttachment(p, e.expiry, Date.now()) : p.body;
  const posts = [...c.posts];
  if (body !== null || !e.expiry) {
    checkBody(body);
    const post: Post = { n: p.n, body, time: p.time, stop: p.stop };
    if (e.expiry) post.until = e.expiry.until;
    posts.push(post);
  }
  return purge({
    ...c,
    record,
    head: c.head + 1,
    tip: await hash(message),
    closed: e.stop,
    latestReceived: { before: c.record, event: e },
    posts: posts.slice(-CACHE),
  });
}
export async function refresh(c: Channel, rpc: RPC) {
  c = purge(c);
  ensure(!c.pending && c.pass && !c.writer);
  const r = await rpc({ op: "read", key: c.key, pass: c.pass, from: c.head });
  ensure("events" in r);
  index(r.head);
  ensure(
    r.head >= c.head &&
      Array.isArray(r.events) &&
      r.events.length === Math.min(PAGE, r.head - c.head),
    "CONFLICT",
  );
  let next = c;
  for (const event of r.events) next = await apply(next, event);
  ensure(!next.closed || next.head === r.head, "CONFLICT");
  return { next: purge(next), more: next.head < r.head };
}
