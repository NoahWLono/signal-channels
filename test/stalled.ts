// SPDX-License-Identifier: AGPL-3.0-only
// Controlled event-loop stalls in two disposable copies of the delivered
// loopback service. No changes to the service, host clock or TCP settings.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { Server } from "node:http";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import init from "../engine/pkg/sender.js";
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
} from "../src/client.ts";
import { connect } from "../src/transport.ts";
import { port } from "./local-pki.ts";

const executable = resolve("build/service/server.mjs");
const host = "127.0.0.1";
const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const stalls = [900, 6300];

async function serve() {
  assert(process.send && process.env.MODE === "local" && process.env.BIND === host);
  assert(process.env.CHANNEL_DATA?.startsWith(resolve("build/stalled-")));
  let listener: Server | undefined;
  let timeouts = 0;
  let heldMs = 0;
  let requests = 0;
  channel("http.server.request.start").subscribe((raw: unknown) => {
    const { server } = raw as { server: Server };
    if (!listener) {
      assert(server instanceof Server);
      listener = server;
      server.on("timeout", () => timeouts++);
    }
    requests++;
  });
  process.on("message", (msg: unknown) => {
    assert(listener);
    if (msg === "sample") {
      process.send!({ heldMs, requests, timeouts });
    } else {
      assert(!heldMs && typeof msg === "number" && stalls.includes(msg));
      setImmediate(() => {
        assert(listener);
        process.send!({
          idleMs: listener.keepAliveTimeout,
          bufferMs: listener.keepAliveTimeoutBuffer,
          requests,
        });
        const before = performance.now();
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, msg);
        heldMs = Math.round(performance.now() - before);
      });
    }
  });
  await import(pathToFileURL(executable).href);
}

function state(path: string) {
  const db = new DatabaseSync(path + "/db.sqlite", { readOnly: true });
  try {
    const row = db
      .prepare(
        "SELECT members, head, tip, (SELECT count(*) FROM post) AS posts, (SELECT count(*) FROM attachment) AS bodies FROM channel",
      )
      .get()!;
    assert.equal(row.head, row.posts);
    return {
      members: Number(row.members),
      posts: Number(row.posts),
      bodies: Number(row.bodies),
      tip: String(row.tip),
    };
  } finally {
    db.close();
  }
}

async function measure(pauseMs: number) {
  const data = resolve(mkdtempSync("build/stalled-"));
  const listen = await port();
  const child = fork(new URL(import.meta.url), [], {
    silent: true,
    execArgv: [],
    env: { MODE: "local", PORT: listen, BIND: host, CHANNEL_DATA: data, CHANNEL_STALL_CHILD: "1" },
  });
  const exit = once(child, "exit");
  const message = async (value: string | number) => {
    const response = once(child, "message", { signal: AbortSignal.timeout(30000) });
    child.send(value);
    return (await response)[0];
  };
  try {
    const [start] = await Promise.race([
      once(child.stdout!, "data", { signal: AbortSignal.timeout(45000) }),
      exit.then(() => {
        throw Error("Local test service stopped at startup");
      }),
    ]);
    assert(String(start).includes("Channels local listening on " + host + " " + listen));
    const config = JSON.parse(readFileSync(data + "/connection.json", "utf8"));
    assert.equal(config.relay, "http://" + host + ":" + listen + "/ohttp");
    const a = connect(config),
      b = connect(config);
    try {
      let writer = (await deliver(await create("Pause control"), a))!;
      let reader = (await deliver(await follow(await invite(writer)), b))!;
      writer = (await deliver(await publish(writer, "Opener"), a))!;
      reader = (await refresh(reader, b)).next;
      assert.deepEqual(reader.posts, writer.posts);
      const pending = await publish(setTimer(writer, 60), "One minute");
      assert(pending.pending?.op === "publish");
      const expiry = pending.pending.event.expiry!;
      const started = pending.posts.at(-1)!.time;
      assert.equal(expiry.until - started, 60000);
      assert.equal(await count(writer, a), 1);
      const { idleMs, bufferMs, requests } = await message(pauseMs);
      const prior = performance.now();
      // Test a real transport failure. Never replay a failed write here.
      const initial = await deliver(pending, a).catch((error) => {
        if (error.message === "NETWORK") return undefined;
        throw error;
      });
      const elapsedMs = Math.round(performance.now() - prior);
      const during = await message("sample");
      assert(during.heldMs >= pauseMs - 1);
      const accepted = state(data);
      if (pauseMs < idleMs + bufferMs) {
        assert(initial && during.requests === requests + 1);
        assert(accepted.posts === 2 && accepted.bodies === 1 && accepted.tip === pending.tip);
      } else {
        assert(
          initial === undefined && during.requests === requests && during.timeouts >= 1,
          "The long pause did not produce a pre-commit idle timeout on this host",
        );
        assert(accepted.posts === 1 && accepted.bodies === 0 && accepted.tip === writer.tip);
      }
      assert(Date.now() < expiry.until);
      reader = (await refresh(reader, b)).next;
      assert.deepEqual(reader.posts, (initial ?? writer).posts);
      const before = reader.posts.map((p) => p.n);
      await delay(Math.max(1, expiry.until - Date.now() + 25));
      assert(Date.now() >= expiry.until);
      const queued = purge(pending);
      assert(queued.pending?.op === "publish" && queued.pending.event.expiry?.data === null);
      // Deliberately pass the original queued object. The send path must
      // check the deadline itself, even if no UI timer has run.
      writer = (await deliver(pending, a))!;
      assert(writer.tip === pending.tip && writer.posts.length === 1);
      const limit = Date.now() + 30000;
      while (state(data).bodies && Date.now() < limit) await delay(300);
      const after = state(data);
      assert(after.posts === 2 && after.bodies === 0 && after.tip === writer.tip);
      assert((await deliver(pending, a))!.tip === writer.tip);
      assert.deepEqual(state(data), after);
      writer = (await deliver(await publish(setTimer(writer, 0), "After the gap"), a))!;
      reader = (await refresh(reader, b)).next;
      assert(reader.tip === writer.tip && reader.head === 3);
      assert.deepEqual(reader.posts, writer.posts);
      const positions = reader.posts.map((p) => p.n);
      assert.deepEqual(positions, [0, 2]);
      await deliver(leave(reader), b);
      const end = state(data);
      assert(end.members === 0 && end.bodies === 0 && end.posts === 3);
      return {
        pauseMs,
        idleMs,
        bufferMs,
        elapsedMs,
        heldMs: during.heldMs,
        timeouts: during.timeouts,
        timerMs: expiry.until - started,
        observedMs: Date.now() - started,
        firstPublish: initial ? "accepted" : "NETWORK",
        receivedForPublish: during.requests - requests,
        postsBeforeRetry: accepted.posts,
        bodiesBeforeRetry: accepted.bodies,
        visibleBeforeExpiry: before,
        bodiesAfterRetry: after.bodies,
        stableTipOnRetry: true,
        positionsAfterRecovery: positions,
        signedPosts: end.posts,
        remaining: end.members,
      };
    } finally {
      a.clear();
      b.clear();
    }
  } finally {
    if (child.connected) child.disconnect();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    const kill = setTimeout(() => child.kill("SIGKILL"), 15000);
    const [code] = await exit;
    clearTimeout(kill);
    rmSync(data, { force: true, recursive: true });
    assert.equal(code, 0);
  }
}

if (process.env.CHANNEL_STALL_CHILD === "1" && process.send) {
  await serve();
} else {
  process.umask(0o077);
  mkdirSync("build", { recursive: true });
  await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });
  const runs = [];
  for (const ms of stalls) {
    console.error("Testing one event-loop pause", ms);
    runs.push(await measure(ms));
  }
  console.log(
    JSON.stringify(
      {
        node: process.version,
        platform: process.platform,
        serviceSHA256: digest(executable),
        sourceSHA256: digest("test/stalled.ts"),
        runs,
        scope:
          "Two temporary services on loopback. Source clients and the packaged local service with its portable credential verifier. OHTTP without a separate relay, proxy or TLS. A test-only wrapper holds the service event loop once. One real minute elapses per case. Results depend on scheduling, idle timers and socket reuse. No verification-worker shutdown.",
      },
      null,
      2,
    ),
  );
}
