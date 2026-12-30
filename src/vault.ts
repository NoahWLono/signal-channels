// SPDX-License-Identifier: AGPL-3.0-only
import {
  b64,
  ensure,
  exact,
  hash,
  index,
  random,
  token,
  un64,
  utf,
  text,
  Failure,
  padded,
} from "./wire.ts";
import { checkName, apply, purge, type Channel } from "./client.ts";
import { type Connection, suite, validateConnection } from "./transport.ts";
export type State = { channels: Channel[]; connection: Connection };
type Box = { iv: string; data: string };
type Snapshot = Box & { salt: string; revision: string };
export type StoragePort = {
  read(): Promise<Snapshot | undefined>;
  replace(previous: string | undefined, next: Snapshot): Promise<void>;
};
const label = "channels.1.vault";
export function prune(state: State, now = Date.now()): State {
  let changed = false;
  const channels = state.channels.map((c) => {
    const next = purge(c, now);
    if (next !== c) changed = true;
    return next;
  });
  return changed ? { ...state, channels } : state;
}
async function derive(passphrase: string, salt: string) {
  const material = await crypto.subtle.importKey(
    "raw",
    utf(passphrase.normalize("NFC")),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: un64(salt), iterations: 600000 },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
async function wrap(key: CryptoKey, context: string, value: unknown): Promise<Box> {
  const iv = random(12);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: un64(iv), additionalData: utf(context) },
    key,
    utf(padded(value, 4096)),
  );
  return { iv, data: b64(new Uint8Array(ciphertext)) };
}
async function unwrap(key: CryptoKey, context: string, { iv, data }: Box) {
  try {
    const raw = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: un64(iv), additionalData: utf(context) },
      key,
      un64(data),
    );
    return JSON.parse(text(new Uint8Array(raw)));
  } catch {
    throw new Failure("LOCKED");
  }
}
// A revision guard protects the writer ratchet from accidental reuse across tabs.
export class Vault {
  private port: StoragePort;
  private key: CryptoKey;
  private saved: Snapshot;
  private constructor(port: StoragePort, key: CryptoKey, saved: Snapshot) {
    this.port = port;
    this.key = key;
    this.saved = saved;
  }
  static async init(port: StoragePort, passphrase: string, connection: Connection) {
    ensure(passphrase.trim().length >= 12 && passphrase.length <= 512, "SHORT");
    try {
      const { pin } = validateConnection(connection);
      await suite().kem.deserializePublicKey(pin.slice(5, 70).buffer);
    } catch {
      throw new Failure("CONFIG");
    }
    const salt = random(16),
      revision = random(16);
    const key = await derive(passphrase, salt);
    const state: State = { channels: [], connection };
    const saved = { salt, revision, ...(await wrap(key, label + revision, state)) };
    await port.replace(undefined, saved);
    return { vault: new Vault(port, key, saved), state };
  }
  static async unlock(port: StoragePort, passphrase: string) {
    const saved = await port.read();
    ensure(saved, "LOCKED");
    const key = await derive(passphrase, saved.salt);
    const state: State = await unwrap(key, label + saved.revision, saved);
    const vault = new Vault(port, key, saved);
    const fresh = prune(state);
    if (fresh !== state) await vault.save(fresh);
    return { vault, state: fresh };
  }
  // Rewrap only the last committed snapshot. A concurrent writer will
  // cause replace to fail. Old backups still need their old passphrase.
  async changePassphrase(current: string, replacement: string) {
    ensure(replacement.trim().length >= 12 && replacement.length <= 512, "SHORT");
    const previous = this.saved;
    const key = await derive(current, previous.salt);
    const state: State = await unwrap(key, label + previous.revision, previous);
    const salt = random(16),
      revision = random(16);
    const nextKey = await derive(replacement, salt);
    const next = { salt, revision, ...(await wrap(nextKey, label + revision, prune(state))) };
    await this.port.replace(previous.revision, next);
    this.key = nextKey;
    this.saved = next;
  }
  async save(state: State) {
    const { salt, revision: previous } = this.saved;
    const revision = random(16);
    const saved = { salt, revision, ...(await wrap(this.key, label + revision, prune(state))) };
    await this.port.replace(previous, saved);
    this.saved = saved;
  }
}
export async function browserStorage(): Promise<StoragePort> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(label, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("vault");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Failure("STORAGE"));
  });
  return {
    read: () =>
      new Promise((resolve, reject) => {
        const req = db.transaction("vault").objectStore("vault").get(1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(new Failure("STORAGE"));
      }),
    replace: (previous, next) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction("vault", "readwrite", { durability: "strict" });
        const store = tx.objectStore("vault");
        const req = store.get(1);
        let stale = false;
        req.onsuccess = () => {
          if (req.result?.revision !== previous) {
            stale = true;
            tx.abort();
            return;
          }
          store.put(next, 1);
        };
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(new Failure(stale ? "STALE" : "STORAGE"));
      }),
  };
}
// Only followers can link, so secret writer state cannot be cloned. One pass
// means one subscription on all devices. The two parts travel separately.
const transfer = "channels-device:1:";
export async function shareDevice(c: Channel, server: Connection) {
  c = purge(c);
  ensure(c.pass && !c.writer && !c.pending && !c.closed, "READ_ONLY");
  const code = random(18);
  const key = await derive(code, await hash(transfer + server.pin + "/" + server.issuer));
  const { key: pub, name, head, tip, id, record, pass, latestReceived } = c;
  const event = latestReceived?.event ?? null;
  const box = await wrap(key, transfer, {
    key: pub,
    name,
    head: event?.n ?? head,
    tip: event?.prev ?? tip,
    id,
    record: latestReceived?.before ?? record,
    pass,
    event,
    created: Date.now(),
  });
  return { code, packet: transfer + b64(utf(JSON.stringify(box))) };
}
export async function linkDevice(
  code: string,
  packet: string,
  server: Connection,
): Promise<Channel> {
  ensure(code.length === 24 && packet.startsWith(transfer) && packet.length < 40000, "DEVICE");
  const key = await derive(code, await hash(transfer + server.pin + "/" + server.issuer));
  const obj = JSON.parse(text(un64(packet.slice(transfer.length))));
  exact(obj, "iv data");
  const payload = await unwrap(key, transfer, obj);
  exact(payload, "key name head tip id record pass event created");
  const { event, created, ...c } = payload;
  const age = Date.now() - created;
  ensure(Number.isSafeInteger(created) && age >= -120000 && age <= 600000, "LINK_TIME");
  checkName(c.name);
  index(c.head);
  token(c.tip);
  token(c.pass);
  ensure(
    un64(c.key).length === 65 &&
      un64(c.record).length < 5000 &&
      typeof c.id === "string" &&
      c.id.length === 36,
  );
  const channel: Channel = { ...c, posts: [], closed: false };
  if (event === null) return channel;
  const linked = await apply(channel, event);
  ensure(!linked.closed, "CLOSED");
  return linked;
}
