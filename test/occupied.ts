// SPDX-License-Identifier: AGPL-3.0-only
// Companion to https.ts. Keep the production roster occupied while a much
// smaller set of private clients uses the ordinary TLS ingress and services.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { existsSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { PERIOD } from "../src/access.ts";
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
import { Store } from "../src/store.ts";
import { connect, type Connection } from "../src/transport.ts";
import { CAP, Failure } from "../src/wire.ts";

type Restart = (whileDown: () => Promise<void>) => Promise<void>;
type Meter = { exchanges: number };

function summary(ms: number[]) {
  ms.sort((a, b) => a - b);
  const percentile = (q: number) => +ms[Math.ceil(ms.length * q) - 1].toFixed(2);
  return ms.length
    ? {
        count: ms.length,
        medianMs: percentile(0.5),
        p95Ms: percentile(0.95),
        p99Ms: percentile(0.99),
        maxMs: percentile(1),
      }
    : { count: 0 };
}

// Call only on the empty, disposable SQLite database created by https.ts,
// before the ledger process starts. No imported data or production endpoint.
export async function occupy(directory: string, mode: string) {
  assert(mode === "smoke" || mode === "full");
  const full = mode === "full";
  const total = full ? CAP : 128;
  const width = full ? 48 : 8;
  const periods = full ? 96 : 2;
  const seconds = full ? 150 : 45;
  const seeded = total - width;
  const database = directory + "/db.sqlite";
  const copy = directory + "-snapshot";
  const file = copy + "/db.sqlite";
  const fixture = new Store(database, Date.now, "audit");
  const initial = Date.now();
  let writer: Channel;
  try {
    assert.equal(fixture.db.prepare("SELECT COUNT(*) AS n FROM channel").get()!.n, 0);
    writer = (await deliver(await create("Roster under load"), (q) => fixture.dispatch(q)))!;
    const id = Number(fixture.db.prepare("SELECT id FROM channel").get()!.id);
    for (let from = 0; from < seeded; from += 5000) {
      fixture.transaction(() => {
        for (let i = from; i < Math.min(seeded, from + 5000); i++)
          fixture.admit(id, randomBytes(32), initial);
      });
      if ((from + 5000) % 500000 === 0) console.error("Preloaded", Math.min(seeded, from + 5000));
    }
    assert.equal(await count(writer, (q) => fixture.dispatch(q)), seeded);
  } finally {
    fixture.close();
  }
  const preloadSeconds = (Date.now() - initial) / 1000;
  console.error("Ready for live roster checks", seeded);
  return async function exercise(settings: Connection, admin: string, restart: Restart) {
    const relay = new URL(settings.relay);
    assert(relay.protocol === "https:" && relay.hostname === "127.0.0.1");
    const author = connect(settings);
    const readers = Array.from({ length: width }, () => connect(settings));
    // Associate an exchange count with the current refresh, without recording
    // any endpoint, payload, subscriber identifier, post text or ticket.
    const activity = new AsyncLocalStorage<Meter>();
    const events = channel("undici:request:create");
    const onRequest = (event: unknown) => {
      const active = activity.getStore();
      if (!active) return;
      const { request } = event as { request: { origin: string; path: string; method: string } };
      if (
        request.method === "POST" &&
        request.origin === relay.origin &&
        request.path === relay.pathname
      )
        active.exchanges++;
    };
    events.subscribe(onRequest);
    const heads = new Map<number, string>();
    const warm: number[] = [],
      renewed: number[] = [],
      waves: number[] = [];
    const windows = new Set<number>();
    let delivered = 0,
      exchanges = 0,
      empty = 0;
    const remember = (c: Channel | null) => {
      assert(c && c.head === heads.size + 1);
      heads.set(c.head, c.tip);
      writer = c;
    };
    const send = async (timer: number, body: string) =>
      remember(await deliver(await publish(setTimer(writer, timer), body), author));
    const refusal = async (invitation: string) => {
      const candidate = await follow(invitation);
      await assert.rejects(
        deliver(candidate, author),
        (err: unknown) => err instanceof Failure && err.message === "FULL",
      );
    };
    let job: ReturnType<typeof spawn> | undefined;
    let completed: Promise<{ ok: boolean; seconds: number }> | undefined;
    try {
      assert.equal(await count(writer, author), seeded);
      const invitation = await invite(writer);
      const admit = async (code: string) =>
        Promise.all(readers.map(async (rpc) => (await deliver(await follow(code), rpc))!));
      const clients = await admit(invitation);
      const original = new Set(clients.map((c) => c.pass!));
      assert(original.size === width && clients.every((c) => c.pass));
      const fromStart = structuredClone(clients[0]);
      assert.equal(await count(writer, author), total);
      if (full) await refusal(invitation);
      await send(259200, "Before snapshot");
      // An independent, packaged admin process uses the supported SQLite
      // backup API and checks the snapshot while the live service stays up.
      const launched = performance.now();
      job = spawn(process.execPath, [admin, "snapshot", directory, copy], { stdio: "ignore" });
      completed = once(job, "exit").then(
        ([status]) => ({
          ok: status === 0,
          seconds: (performance.now() - launched) / 1000,
        }),
        () => ({ ok: false, seconds: 0 }),
      );
      for (let i = 0; i < 3000 && !existsSync(file); i++) {
        assert.equal(job.exitCode, null, "Snapshot did not start");
        await delay(10);
      }
      assert(existsSync(file));
      const sourceBytes = statSync(database).size;
      const before = statSync(file).size;
      await send(60, "Publish while snapshotting");
      const after = statSync(file).size;
      const concurrentWrite = job.exitCode === null && after < sourceBytes;
      console.error("Snapshot and publish", before, after, sourceBytes);
      const firstExpiry = writer.posts[1].until!;
      const start = performance.now();
      for (let i = 0; i <= periods; i++) {
        const target = start + i * seconds * 1000;
        while (performance.now() < target) await delay(target - performance.now());
        assert(performance.now() - target < 30000, "Suspended during roster test");
        if (i === 1) {
          const pending = await publish(setTimer(writer, 0), "Queued during gateway restart");
          // Exercise the real route and failure while the gateway is stopped.
          // Repeat the same signed envelope after recovery to test idempotency.
          await restart(async () => {
            await assert.rejects(
              deliver(pending, author),
              (e: unknown) =>
                e instanceof Failure && ["NETWORK", "UNAVAILABLE"].includes(e.message),
            );
          });
          remember(await deliver(pending, author));
          const duplicate = await deliver(pending, author);
          assert(duplicate && duplicate.tip === writer.tip && duplicate.head === writer.head);
          assert.equal(await count(writer, author), total);
          console.error("Restart and replay accepted once");
        } else if (i > 0 && i % 5 === 0) {
          if (i % 10 === 0) await send(259200, ("Timed update " + i).padEnd(4096, "."));
          else await send(0, "Short update " + i);
        }
        const begin = performance.now();
        windows.add(Math.floor(Date.now() / PERIOD));
        await Promise.all(
          clients.map((previous, j) =>
            activity.run({ exchanges: 0 }, async () => {
              const t = performance.now();
              const { next, more } = await refresh(previous, readers[j]);
              const elapsed = performance.now() - t;
              const n = activity.getStore()!.exchanges;
              assert(n >= 1 && n <= 4);
              exchanges += n;
              (n === 1 ? warm : renewed).push(elapsed);
              assert(!more && next.head === writer.head && next.tip === writer.tip);
              assert.deepEqual(next.posts, purge(writer).posts);
              if (i === 0) assert(next.posts.length === 2 && Date.now() < firstExpiry);
              if (Date.now() >= firstExpiry) assert(!next.posts.some((p) => p.n === 1));
              const delta = next.head - previous.head;
              if (!delta) empty++;
              // Every new post must be read while live, including the first
              // timed body. Later refreshes must also prune expired cached text.
              assert.equal(next.posts.filter((p) => p.n >= previous.head).length, delta);
              delivered += delta;
              clients[j] = next;
            }),
          ),
        );
        waves.push(performance.now() - begin);
        if (i % 12 === 0)
          console.error("Live roster wave", i, "of", periods, "verified", delivered);
      }
      const duration = (performance.now() - start) / 1000;
      assert(Date.now() >= firstExpiry && duration >= periods * seconds - 0.1);
      const backup = await completed;
      assert(backup.ok && !existsSync(copy + "/gateway.json"));
      if (full) assert(windows.size >= 16 && renewed.length >= 16 * width && warm.length > 0);
      assert.equal(delivered, writer.head * width);
      assert.equal(renewed.length + warm.length, (periods + 1) * width);
      const view = new DatabaseSync(file, { readOnly: true });
      let saved: number;
      try {
        const row = view
          .prepare("SELECT head,tip,members FROM channel WHERE pub=?")
          .get(writer.key)!;
        saved = Number(row.head);
        assert(
          saved >= 1 &&
            saved <= writer.head &&
            heads.get(saved) === row.tip &&
            row.members === total,
        );
      } finally {
        view.close();
      }
      // Query by this fixture's channel only. The generic HTTPS test also
      // writes to its own independent channel on the same ledger.
      const live = new DatabaseSync(database, { readOnly: true });
      try {
        const row = live
          .prepare("SELECT id,head,tip,members FROM channel WHERE pub=?")
          .get(writer.key)!;
        assert(row.head === writer.head && row.tip === writer.tip && row.members === total);
        assert.equal(
          live.prepare("SELECT COUNT(*) AS n FROM post WHERE channel=?").get(row.id)!.n,
          writer.head,
        );
        assert(!live.prepare("SELECT n FROM attachment WHERE channel=? AND n=1").get(row.id));
      } finally {
        live.close();
      }
      // Catch up from the invitation checkpoint without a cached credential.
      readers[0].clear();
      const { next, more } = await refresh(fromStart, readers[0]);
      assert(!more && next.head === writer.head && next.tip === writer.tip);
      assert.deepEqual(next.posts, purge(writer).posts);
      if (full) await delay(61000); // retain the standard 300/minute ingress budget
      await Promise.all(
        clients.map(async (client, j) => {
          assert.equal(await deliver(leave(client), readers[j]), null);
        }),
      );
      assert.equal(await count(writer, author), seeded);
      const fresh = await admit(await invite(writer));
      assert(fresh.every((c) => c.pass && !original.has(c.pass)));
      assert.equal(new Set(fresh.map((c) => c.pass)).size, width);
      assert.equal(await count(writer, author), total);
      if (full) await refusal(await invite(writer));
      return {
        roster: total,
        bulkTicketRows: seeded,
        preloadSeconds,
        activeClients: width,
        pollSeconds: seconds,
        waves: periods + 1,
        observedSeconds: +duration.toFixed(2),
        signedPosts: writer.head,
        verifiedDeliveries: delivered,
        refreshes: renewed.length + warm.length,
        emptyRefreshes: empty,
        utcCredentialWindows: windows.size,
        encryptedRefreshRequests: exchanges,
        singleExchange: summary(warm),
        multipleExchanges: summary(renewed),
        wholeWave: summary(waves),
        overflowChecks: full ? 2 : 0,
        slotsReleasedAndReplaced: width,
        finalCount: total,
        outageReported: true,
        retriedWithoutDuplication: true,
        expiredAttachmentRemoved: true,
        offlineCatchUpAfterExpiry: true,
        adminSnapshot: {
          validation: "PASS",
          seconds: +backup.seconds.toFixed(2),
          sourceBytes,
          bytesBeforePublish: before,
          bytesAfterPublish: after,
          writeReturnedDuringCopy: concurrentWrite,
          signedPrefixLength: saved,
          matchedPublisherTip: true,
          roster: total,
          gatewayKeyIncluded: false,
        },
        scope:
          "One local TLS fixture under competing work. Synthetic bulk rows plus concurrent active test readers with independent tickets and credential caches in one process. 150-second foreground-style waves in full mode. Times include client cryptography and scheduling. No remote devices, failover or throughput guarantee.",
      };
    } finally {
      events.unsubscribe(onRequest);
      activity.disable();
      for (const rpc of [...readers, author]) rpc.clear();
      if (job && job.exitCode === null && job.signalCode === null) job.kill("SIGTERM");
      await completed;
    }
  };
}
