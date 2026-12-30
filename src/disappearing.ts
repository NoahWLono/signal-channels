// SPDX-License-Identifier: AGPL-3.0-only
// A timed post is a small encrypted attachment. The sender encrypts its
// one-time key and authenticated metadata as an ordinary Sender Key message.
// Removing the attachment leaves that message intact for ratchet advancement.
// No part of the attachment key or IV is serialized outside the sealed header.
import {
  ensure,
  exact,
  hash,
  b64,
  un64,
  random,
  token,
  utf,
  text,
  MIN_TIMER,
  MAX_TIMER,
  type Expiring,
} from "./wire.ts";

type Head = { key: string; n: number; prev: string; time: number; stop: boolean };
type Header = Head & { until: number; digest: string; material: string; iv: string };
export function validTimer(seconds: number) {
  ensure(
    Number.isInteger(seconds) && seconds >= MIN_TIMER && seconds <= MAX_TIMER && seconds % 60 === 0,
    "TIMER",
  );
}
function context(h: Head, until: number) {
  return utf(JSON.stringify(["channels.1.attachment", h.key, h.n, h.prev, h.time, h.stop, until]));
}
const aes = (material: string, op: "encrypt" | "decrypt") =>
  crypto.subtle.importKey("raw", un64(material), "AES-GCM", false, [op]);
export async function attach(
  h: Head,
  body: string,
  seconds: number,
): Promise<{ header: Header; expiry: Expiring }> {
  validTimer(seconds);
  const until = h.time + seconds * 1000;
  const material = random(),
    iv = random(12);
  const bytes = utf(body);
  ensure(bytes.length >= 1 && bytes.length <= 4096, "BODY");
  const block = new Uint8Array(Math.ceil((bytes.length + 2) / 1024) * 1024);
  new DataView(block.buffer).setUint16(0, bytes.length);
  block.set(bytes, 2);
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: un64(iv), additionalData: context(h, until) },
    await aes(material, "encrypt"),
    block,
  );
  const data = b64(new Uint8Array(cipher)),
    digest = await hash(data);
  return { header: { ...h, until, material, iv, digest }, expiry: { until, digest, data } };
}
export async function readAttachment(
  h: Header,
  expiry: Expiring,
  now: number,
): Promise<string | null> {
  exact(h, "key n prev time stop until digest material iv");
  ensure(h.until === expiry.until && h.digest === expiry.digest, "CONFLICT");
  validTimer((h.until - h.time) / 1000);
  token(h.material);
  ensure(typeof h.iv === "string" && h.iv.length === 16 && un64(h.iv).length === 12);
  // The reader still consumes and validates the sealed header. Never open
  // the attachment if a late service or replay hands out an expired copy.
  if (now >= h.until) return null;
  ensure(expiry.data !== null, "CLOCK");
  const block = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: un64(h.iv), additionalData: context(h, h.until) },
    await aes(h.material, "decrypt"),
    un64(expiry.data),
  );
  const size = new DataView(block).getUint16(0);
  ensure(
    size >= 1 && size <= 4096 && Math.ceil((size + 2) / 1024) * 1024 === block.byteLength,
    "BODY",
  );
  return text(new Uint8Array(block, 2, size));
}
