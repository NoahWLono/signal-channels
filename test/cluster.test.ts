import test from "node:test";
import { once } from "node:events";
import { createServer } from "node:net";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { connect } from "../src/transport.ts";
import {
  count,
  create,
  deliver,
  follow,
  invite,
  publish,
  refresh,
  leave,
  setTimer,
} from "../src/client.ts";
import init from "../engine/pkg/sender.js";
await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });
async function port() {
  const s = createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const a = s.address();
  assert(a && typeof a === "object");
  s.close();
  return String(a.port);
}
test(
  "two gateway processes, separate relay and overlapping end-to-end clients",
  { timeout: 240000 },
  async (t) => {
    mkdirSync("build", { recursive: true });
    const dir = mkdtempSync("build/cluster-");
    const gp = await port(),
      rp = await port();
    const endpoint = (p: string) => "http://127.0.0.1:" + p + "/ohttp";
    const children: ChildProcess[] = [];
    t.after(async () => {
      for (const child of children.reverse()) {
        if (child.exitCode === null && !child.signalCode) {
          const ended = once(child, "exit");
          child.kill("SIGTERM");
          const [status, signal] = await ended;
          assert.equal(signal, null);
          assert.equal(status, 0);
        }
      }
      rmSync(dir, { recursive: true, force: true });
    });
    const start = async (MODE: string, PORT: string) => {
      const proc = spawn(process.execPath, [process.env.CHANNEL_SERVICE ?? "src/main.ts"], {
        env: {
          ...process.env,
          MODE,
          CHANNEL_NATIVE_ISSUER: MODE === "gateway" ? process.env.CHANNEL_TEST_NATIVE : undefined,
          PORT,
          BIND: "127.0.0.1",
          CHANNEL_DATA: dir,
          WORKERS: MODE === "gateway" ? "2" : "1",
          LOOPBACK_PROXY: "0",
          RELAY_URL: endpoint(rp),
          GATEWAY_URL: endpoint(gp),
        },
        stdio: ["ignore", "ignore", "inherit"],
      });
      children.push(proc);
      for (let i = 0; i < 300; i++) {
        assert.equal(proc.exitCode, null);
        try {
          if ((await fetch("http://127.0.0.1:" + PORT + "/healthz")).ok) return;
        } catch {}
        await delay(100);
      }
      assert.fail("server startup");
    };
    await start("gateway", gp);
    await start("relay", rp);
    const config = JSON.parse(readFileSync(dir + "/connection.json", "utf8"));
    const rpc = connect(config);
    const owner = (await deliver(await create("Concurrent readers"), rpc))!;
    const secret = await invite(owner);
    const readers = await Promise.all(Array.from({ length: 32 }, () => follow(secret)));
    const clients = readers.map(() => connect(config));
    const began = performance.now();
    let active = await Promise.all(
      readers.map(async (c, i) => {
        await Promise.all([deliver(c, clients[i]), deliver(c, clients[i])]);
        return { ...c, pending: undefined };
      }),
    );
    const joined = performance.now() - began;
    assert.equal(await count(owner, rpc), 32);
    const points = [];
    let sent = owner;
    // Keep well below the real relay's per-peer limit, including renewals.
    for (const size of [32, 256, 2048, 4096]) {
      const body = String(size).padEnd(size, ".");
      sent = setTimer(sent, size >= 2048 ? 3 * 86400 : 0);
      sent = (await deliver(await publish(sent, body), rpc))!;
      const start = performance.now();
      const latencies: number[] = [];
      await Promise.all(
        active.map(async (c, i) => {
          const r = await refresh(c, clients[i]);
          assert.deepEqual(r.next.posts, sent.posts);
          active[i] = { ...r.next, pending: undefined };
          latencies.push(performance.now() - start);
        }),
      );
      latencies.sort((a, b) => a - b);
      const quantile = (p: number) => +latencies[Math.ceil(latencies.length * p) - 1].toFixed(1);
      points.push({
        postBytes: size,
        disappearingAfterDays: size >= 2048 ? 3 : 0,
        readers: latencies.length,
        medianMs: quantile(0.5),
        p95Ms: quantile(0.95),
        maxMs: quantile(1),
      });
    }
    await Promise.all(active.map((c, i) => deliver(leave(c), clients[i])));
    assert.equal(await count(sent, rpc), 0);
    rpc.clear();
    for (const c of clients) c.clear();
    if (process.env.CHANNEL_METRICS)
      writeFileSync(
        process.env.CHANNEL_METRICS,
        JSON.stringify(
          {
            node: process.version,
            platform: process.platform,
            readerStates: 32,
            duplicateJoinRequests: 64,
            subscriptions: 32,
            joinBurstMs: +joined.toFixed(1),
            gatewayWorkers: 2,
            verifier: process.env.CHANNEL_TEST_NATIVE ? "native" : "Wasm",
            separateRelay: true,
            signedPostDeliveries: 128,
            remainingAfterLeave: 0,
            rounds: points,
            scope:
              "Disposable loopback, one Node client process, 32 parallel reader states, independent credential caches, end-to-end OHTTP, issuance on initial reads, fresh proof per page, signature verification and decryption. Includes host contention. No WAN, mobile OS or production throughput claim.",
          },
          null,
          2,
        ) + "\n",
      );
  },
);
