// SPDX-License-Identifier: AGPL-3.0-only
// Full read path benchmark on a fresh, disposable, loopback-only fixture.
// Distinct indexed tickets and empty client credential caches. Each worker
// hosts one local gateway. The separate ingress is exercised by soak.ts.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { CAP, type RPC } from "../src/wire.ts";
import { verifier, reader as credentialReader, type StorageRPC } from "../src/access.ts";
import { Store } from "../src/store.ts";
import { gateway, http, makeKeys } from "../src/http.ts";
import { connect } from "../src/transport.ts";
import { nativeIssuer } from "../src/native.ts";
import {
  create,
  deliver,
  invite,
  follow,
  refresh,
  setTimer,
  publish,
  count,
  type Channel,
} from "../src/client.ts";
import init from "../engine/pkg/sender.js";

type State = {
  n: number;
  workers: number;
  overlap: number;
  verifier: "native" | "Wasm";
  direct: boolean;
  created: number;
  ready: number;
  reader: Channel;
  expected: { tip: string; posts: Channel["posts"] };
  keys: Awaited<ReturnType<typeof makeKeys>>;
};

type Progress = { through: number; issued: number; pages: number; encrypted: number };
const filename = "db.sqlite";
const testPass = (i: number) =>
  createHash("sha256")
    .update("synthetic.only." + i)
    .digest("base64url");
const save = (path: string, state: unknown) => {
  writeFileSync(path + ".next", JSON.stringify(state), { mode: 0o600, flush: true });
  renameSync(path + ".next", path);
};
const load = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8"));
const native = process.env.CHANNEL_TEST_NATIVE;
await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });

async function setup(folder: string) {
  const n = Number(process.env.CHANNEL_VERIFIED_READERS ?? 256);
  const workers = Number(process.env.CHANNEL_VERIFIED_WORKERS ?? 2);
  const overlap = Number(process.env.CHANNEL_VERIFIED_WIDTH ?? 4);
  assert(Number.isSafeInteger(n) && n >= 1 && n <= CAP);
  assert(Number.isSafeInteger(workers) && workers >= 1 && workers <= Math.min(n, 8));
  assert(Number.isSafeInteger(overlap) && overlap >= 1 && overlap <= 16);
  const created = Date.now();
  const db = new Store(folder + "/" + filename);
  const rpc: RPC = (q) => db.dispatch(q);
  try {
    const writer = (await deliver(await create("Full read path"), rpc))!;
    const reader = await follow(await invite(writer));
    // All synthetic recipients begin at the same verified invitation
    // checkpoint. Enrollment is a local bulk load, as in fanout.ts.
    delete reader.pending;
    delete reader.pass;
    const id = Number(db.db.prepare("SELECT id FROM channel").get()!.id);
    for (let from = 0; from < n; from += 5000) {
      db.transaction(() => {
        for (let i = from; i < Math.min(n, from + 5000); i++) {
          db.admit(id, createHash("sha256").update(testPass(i)).digest(), created);
        }
      });
      if ((from + 5000) % 500000 === 0) console.error("admitted", from + 5000);
    }
    assert.equal(await count(writer, rpc), n);
    assert.equal(db.db.prepare("SELECT count(*) AS n FROM follower").get()!.n, n);
    const sent = (await deliver(
      await publish(
        setTimer(writer, 3 * 86400),
        "One signed, timed broadcast for all active subscriptions.",
      ),
      rpc,
    ))!;
    assert.equal(db.db.prepare("SELECT count(*) AS n FROM post").get()!.n, 1);
    assert.equal(db.db.prepare("SELECT count(*) AS n FROM attachment").get()!.n, 1);
    const state: State = {
      n,
      direct: process.env.CHANNEL_VERIFIED_DIRECT === "1",
      workers,
      overlap,
      created,
      ready: Date.now(),
      reader,
      expected: { tip: sent.tip, posts: sent.posts },
      keys: await makeKeys(),
      verifier: native ? "native" : "Wasm",
    };
    for (let slot = 0; slot < workers; slot++)
      save(folder + "/" + slot + ".json", {
        through: Math.floor((slot * n) / workers),
        issued: 0,
        pages: 0,
        encrypted: 0,
      });
    save(folder + "/state.json", state);
  } finally {
    db.close();
  }
}

async function readRange(folder: string, slot: number) {
  const state = load<State>(folder + "/state.json");
  const checkpoint = folder + "/" + slot + ".json";
  const progress = load<Progress>(checkpoint);
  const end = Math.floor(((slot + 1) * state.n) / state.workers);
  const db = new Store(folder + "/" + filename);
  let failure = false;
  const issuer = native
    ? await nativeIssuer(native, state.keys.issuerSeed, () => {
        failure = true;
      })
    : undefined;
  const dispatch: StorageRPC = async (q) => {
    assert(q.op === "issue" || q.op === "cleared");
    const result = await db.dispatch(q);
    if (q.op === "issue") progress.issued++;
    else progress.pages++;
    return result;
  };
  let server: ReturnType<typeof http> | undefined;
  try {
    let make: () => ReturnType<typeof connect>;
    if (state.direct) {
      const access = verifier(state.keys.issuerSeed, dispatch, Date.now, issuer);
      make = () => credentialReader(access.issuer, access.process);
    } else {
      const g = await gateway(state.keys, dispatch, issuer);
      server = http({
        ingress: false,
        handler: (body) => {
          progress.encrypted++;
          return g.call(body);
        },
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      assert(address && typeof address !== "string");
      const connection = {
        relay: "http://127.0.0.1:" + address.port + "/ohttp",
        pin: g.pin,
        issuer: g.issuer,
      };
      make = () => connect(connection);
    }
    const run = async (i: number) => {
      const transport = make();
      try {
        const { next, more } = await refresh({ ...state.reader, pass: testPass(i) }, transport);
        assert(!more && !failure && next.head === 1 && next.tip === state.expected.tip);
        assert.deepEqual(next.posts, state.expected.posts);
      } finally {
        transport.clear();
      }
    };
    const checkpointEvery = state.n < 20000 ? 128 : 2048;
    let saved = progress.through;
    while (progress.through < end) {
      const batch = Math.min(state.overlap, end - progress.through);
      await Promise.all(Array.from({ length: batch }, (_, i) => run(progress.through + i)));
      progress.through += batch;
      if (progress.through - saved >= checkpointEvery || progress.through === end) {
        save(checkpoint, progress);
        saved = progress.through;
        parentPort!.postMessage(progress.through);
      }
    }
  } finally {
    server?.close();
    server?.closeAllConnections();
    await issuer?.close();
    db.close();
  }
}

if (isMainThread) {
  process.umask(0o077);
  mkdirSync("build", { recursive: true });
  const resume = process.env.CHANNEL_VERIFIED_RESUME;
  if (resume) assert(/^build\/verified-[a-zA-Z0-9]{6}$/.test(resume));
  const folder = resume ?? mkdtempSync("build/verified-");
  console.error("Synthetic fixture", folder);
  if (!resume) await setup(folder);
  const s = load<State>(folder + "/state.json");
  assert.equal(s.verifier, native ? "native" : "Wasm");
  const starts = Array.from({ length: s.workers }, (_, i) => Math.floor((i * s.n) / s.workers));
  const completed = starts.map(
    (start, i) => load<Progress>(folder + "/" + i + ".json").through - start,
  );
  const started = Date.now();
  const initial = completed.reduce((a, b) => a + b, 0);
  let last = started;
  const jobs = starts.map((base, slot) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { folder, slot } });
    worker.on("message", (cursor: number) => {
      completed[slot] = cursor - base;
      const total = completed.reduce((a, b) => a + b, 0);
      if (Date.now() - last > 60000 || total === s.n) {
        last = Date.now();
        console.error(
          "verified",
          total,
          "of",
          s.n,
          "run reads/s",
          (((total - initial) * 1000) / (last - started)).toFixed(2),
        );
      }
    });
    return worker;
  });
  try {
    const exits = await Promise.all(jobs.map((job) => once(job, "exit")));
    assert(exits.every(([code]) => code === 0));
    assert.equal(
      completed.reduce((a, b) => a + b, 0),
      s.n,
    );
    const progress = starts.map((_, slot) => load<Progress>(folder + "/" + slot + ".json"));
    const issued = progress.reduce((a, b) => a + b.issued, 0);
    const verified = progress.reduce((a, b) => a + b.pages, 0);
    const calls = progress.reduce((a, b) => a + b.encrypted, 0);
    assert(
      issued >= s.n && verified === s.n && (s.direct ? calls === 0 : calls >= issued + verified),
    );
    const elapsed = (Date.now() - s.ready) / 1000;
    console.log(
      JSON.stringify(
        {
          node: process.version,
          platform: process.platform,
          verifier: s.verifier,
          transport: s.direct ? "in-process" : "OHTTP loopback",
          distinctSubscriptions: s.n,
          successfulIssuanceChecks: issued,
          encryptedHttpRequests: calls,
          acceptedPresentations: verified,
          verifiedAndDecryptedTimedPosts: s.n,
          postRows: 1,
          attachmentRows: 1,
          gatewayWorkers: s.workers,
          maximumReadsInFlight: s.overlap * s.workers,
          setupSeconds: (s.ready - s.created) / 1000,
          readElapsedSeconds: elapsed,
          readsPerSecond: +(s.n / elapsed).toFixed(2),
          scope:
            "One synthetic ledger and signed three-day post. Local bulk enrollment, common verified invitation checkpoint. Fresh client cache per ticket. " +
            (s.direct
              ? "In-process RPC through the issuer and verifier. No HTTP or OHTTP."
              : "Loopback HTTP with OHTTP directly to local gateways.") +
            " Each successful cursor read requires credential issuance, randomized proof, signature, chain and plaintext checks. Times include host contention and any pauses. No separate relay, TLS, WAN, mobile devices or simultaneous audience. Counts cover completed ranges.",
        },
        null,
        2,
      ),
    );
    if (!resume) rmSync(folder, { recursive: true });
  } finally {
    await Promise.all(jobs.map((job) => job.terminate()));
  }
} else {
  await readRange(workerData.folder, workerData.slot);
}
