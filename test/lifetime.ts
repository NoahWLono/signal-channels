// SPDX-License-Identifier: AGPL-3.0-only
// Invoked only by the disposable loopback TLS fixture. Wall-clock integration
// test of signed deadlines, encrypted local storage and credential renewal.
import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { PERIOD } from "../src/access.ts";
import { connect, type Connection } from "../src/transport.ts";
import {
  count,
  create,
  deliver,
  follow,
  invite,
  leave,
  publish,
  purge,
  refresh,
  setTimer,
  type Channel,
} from "../src/client.ts";
import { Vault, linkDevice, shareDevice, type StoragePort } from "../src/vault.ts";
import { Failure } from "../src/wire.ts";

function memory() {
  let snapshot: Awaited<ReturnType<StoragePort["read"]>>;
  const storage: StoragePort = {
    read: async () => snapshot,
    replace: async (previous, next) => {
      assert(snapshot?.revision === previous);
      snapshot = structuredClone(next);
    },
  };
  return storage;
}

async function waitUntil(deadline: number) {
  while (deadline > Date.now()) await delay(deadline - Date.now());
}

export async function lifetime(settings: Connection, ledger: string, mode: string) {
  assert(mode === "8h" || mode === "1m");
  const relay = new URL(settings.relay);
  assert(relay.protocol === "https:" && relay.hostname === "127.0.0.1");
  const seconds = mode === "8h" ? 8 * 3600 : 60;
  const poll = mode === "8h" ? 150 : 10;
  const author = connect(settings);
  const watching = connect(settings);
  const asleep = connect(settings);
  const leaving = connect(settings);
  const linked = connect(settings);
  const store = memory();
  const passphrase = crypto.randomUUID();
  const db = new DatabaseSync(ledger, { readOnly: true });
  db.exec("PRAGMA busy_timeout=5000");
  // Count only requests made while refreshing the continuously active reader.
  // Do not record parameters, credentials, headers, data or per-reader logs.
  const events = channel("undici:request:create");
  let duringRefresh = false,
    exchanges = 0;
  const onRequest = (event: unknown) => {
    const { request } = event as { request: { origin: string; path: string; method: string } };
    if (
      duringRefresh &&
      request.method === "POST" &&
      request.origin === relay.origin &&
      request.path === relay.pathname
    )
      exchanges++;
  };
  const numbers = (c: Channel) => c.posts.map((p) => p.n);
  let refreshes = 0,
    warm = 0,
    cold = 0;
  const utcWindows = new Set<number>();
  async function checkActive(c: Channel, expected: Channel) {
    const before = exchanges;
    duringRefresh = true;
    try {
      const { next, more } = await refresh(c, watching);
      assert(!more && next.head === expected.head && next.tip === expected.tip);
      assert.deepEqual(next.posts, purge(expected).posts);
      assert(exchanges > before);
      if (exchanges - before === 1) warm++;
      else cold++;
      refreshes++;
      utcWindows.add(Math.floor(Date.now() / PERIOD));
      return next;
    } finally {
      duringRefresh = false;
    }
  }
  events.subscribe(onRequest);
  try {
    let writer = (await deliver(await create("Elapsed timers"), author))!;
    const invitation = await invite(writer);
    const subscribe = async (rpc: ReturnType<typeof connect>) =>
      (await deliver(await follow(invitation), rpc))!;
    let active = await subscribe(watching);
    const dormant = await subscribe(asleep);
    const departing = await subscribe(leaving);
    const shared = await shareDevice(departing, settings);
    const second = await linkDevice(shared.code, shared.packet, settings);
    assert.equal(await count(writer, author), 3);
    // A stored, unrefreshed checkpoint can catch up after a timed gap.
    const id = db.prepare("SELECT id FROM channel WHERE pub=?").get(writer.key)!.id;
    const rows = (table: "attachment" | "post") =>
      db
        .prepare("SELECT n FROM " + table + " WHERE channel=? ORDER BY n")
        .all(id)
        .map((row) => Number(row.n));
    const headers = () =>
      db.prepare("SELECT envelope FROM post WHERE channel=? AND n<2 ORDER BY n").all(id);
    const send = async (timer: number, text: string) => {
      writer = (await deliver(await publish(setTimer(writer, timer), text), author))!;
    };
    await send(3 * 86400, "Three days");
    const start = performance.now();
    await send(seconds, "Middle post");
    const middle = writer.posts[1];
    const deadline = middle.until!;
    assert.equal(deadline - middle.time, seconds * 1000);
    assert.deepEqual(rows("attachment"), [0, 1]);
    const signed = headers();
    active = await checkActive(active, writer);
    assert.deepEqual(numbers(active), [0, 1]);
    // Save the live reader state as an encrypted snapshot at the same point.
    // It remains unopened until expiry, like a device suspended at this step.
    {
      const { vault } = await Vault.init(store, passphrase, settings);
      await vault.save({ channels: [active], connection: settings });
    }
    const revision = (await store.read())!.revision;
    const prepared = (await refresh(second, linked)).next;
    assert.deepEqual(numbers(prepared), [0, 1]);
    const nextWindow = (Math.floor(Date.now() / PERIOD) + 1) * PERIOD;
    assert.equal(await deliver(leave(departing), leaving), null);
    assert.equal(await count(writer, author), 2);
    // An issued credential can outlive departure. Do not claim instant
    // revocation. Check the linked reader after crossing a real boundary.
    const revoked = async () => {
      await assert.rejects(
        refresh(prepared, linked),
        (e: unknown) => e instanceof Failure && e.message === "REVOKED",
      );
    };
    let checkedRenewal = false;
    const expectedPolls = seconds / poll;
    const started = Date.now();
    console.error("Elapsed timer started", mode);
    for (let i = 1; i < expectedPolls; i++) {
      await waitUntil(middle.time + i * poll * 1000);
      assert(Date.now() < deadline, "Host stopped during elapsed timer test");
      active = await checkActive(active, writer);
      assert.deepEqual(numbers(active), [0, 1]);
      if (!checkedRenewal && Date.now() >= nextWindow + 1000) {
        await revoked();
        checkedRenewal = true;
        console.error("A linked reader could not renew after leaving");
      }
      if (i % 24 === 0) console.error("Elapsed timer polls", i, "of", expectedPolls);
    }
    assert.deepEqual(rows("attachment"), [0, 1]);
    await waitUntil(deadline + 250);
    assert(performance.now() - start >= seconds * 1000 - 1000);
    assert.deepEqual(numbers(purge(writer)), [0]);
    // The transport no longer returns expired data, including during the
    // ordinary lag between the signed deadline and the next storage sweep.
    const response = await asleep({ op: "read", key: dormant.key, pass: dormant.pass!, from: 0 });
    assert("events" in response && response.events.length === 2);
    assert(response.events[0].expiry?.data && response.events[1].expiry);
    assert.equal(response.events[1].expiry.data, null);
    active = await checkActive(active, writer);
    assert.deepEqual(numbers(active), [0]);
    assert(!active.latestReceived);
    const opened = await Vault.unlock(store, passphrase);
    assert((await store.read())!.revision !== revision);
    const resumed = opened.state.channels[0];
    assert.deepEqual(numbers(resumed), [0]);
    assert(!resumed.latestReceived);
    for (let i = 0; i < 60 && rows("attachment").length > 1; i++) await delay(500);
    assert.deepEqual(rows("attachment"), [0]);
    assert.deepEqual(rows("post"), [0, 1]);
    assert.deepEqual(headers(), signed);
    if (mode === "8h") {
      assert(checkedRenewal);
      assert(utcWindows.size >= 32 && cold >= 32);
    }
    assert(warm > 0 && cold > 0 && refreshes === expectedPolls + 1);
    await send(0, "After expiry");
    assert.deepEqual(numbers(writer), [0, 2]);
    for (const [before, rpc] of [
      [active, watching],
      [resumed, watching],
      [dormant, asleep],
    ] as const) {
      const r = await refresh(before, rpc);
      assert(!r.more && r.next.tip === writer.tip && r.next.head === 3);
      assert.deepEqual(r.next.posts, writer.posts);
    }
    assert.equal(await deliver(leave(active), watching), null);
    assert.equal(await deliver(leave(dormant), asleep), null);
    assert.equal(await count(writer, author), 0);
    return {
      timerSeconds: seconds,
      observedSeconds: Math.floor((Date.now() - middle.time) / 1000),
      waitingAfterSetupSeconds: Math.floor((Date.now() - started) / 1000),
      pollSeconds: poll,
      refreshes,
      utcCredentialWindows: utcWindows.size,
      singleExchangeRefreshes: warm,
      multipleExchangeRefreshes: cold,
      encryptedActiveReaderRequests: exchanges,
      linkedRenewalRejectedAfterDeparture: checkedRenewal,
      noExpiredBodyOnWire: true,
      originalSignedHeadersUnchanged: true,
      encryptedBodyRows: [2, 1],
      visiblePostsAfterCatchUp: [0, 2],
      prunedOnVaultUnlock: true,
      verifiedThroughGap: true,
      remaining: 0,
      scope:
        "Real elapsed time over the local TLS fixture. One continuously polling client, its encrypted in-memory vault snapshot, an offline reader and a departing linked subscription. No UI, suspended OS or physical device.",
    };
  } finally {
    events.unsubscribe(onRequest);
    for (const rpc of [author, watching, asleep, leaving, linked]) rpc.clear();
    db.close();
  }
}
