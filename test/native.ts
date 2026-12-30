// SPDX-License-Identifier: AGPL-3.0-only
// Standalone benchmark and cross-check. Does not dispatch network requests.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import init, { ReadIssuer, ReadPass } from "../engine/pkg/sender.js";
import { b64, random, un64 } from "../src/wire.ts";
import { nativeIssuer } from "../src/native.ts";
import { type Issuer } from "../src/access.ts";

await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });
const binary = resolve(process.env.CHANNEL_TEST_NATIVE ?? "native/target/release/channels-issuer");
const sample = Number(process.env.CHANNEL_BENCH_N ?? 256);
assert(Number.isInteger(sample) && sample >= 32 && sample <= 10000);
const seed = random();
const epoch = 100;
const wasm = new ReadIssuer(un64(seed));
const native = await nativeIssuer(binary, seed, () => {
  throw Error("issuer stopped early");
});
const channel = un64(random(65)),
  ticket = un64(random());
const report: Record<string, unknown> = {
  platform: process.platform,
  architecture: process.arch,
  node: process.version,
  sample,
  scope:
    "Local sequential and 32-outstanding credential operations. WebAssembly runs in Node. A single native child receives requests over private pipes. Measurements include host contention and exclude the ledger and network.",
};
async function rate(n: number, work: (i: number) => Promise<void>, outstanding = 1) {
  const start = performance.now();
  for (let i = 0; i < n; i += outstanding) {
    await Promise.all(Array.from({ length: Math.min(n - i, outstanding) }, (_, j) => work(i + j)));
  }
  const elapsed = performance.now() - start;
  return {
    count: n,
    outstanding,
    elapsedMs: +elapsed.toFixed(2),
    operationsPerSecond: +((n * 1000) / elapsed).toFixed(1),
  };
}
try {
  assert.deepEqual(native.public_key(), wasm.public_key());
  for (const signer of [native, wasm]) {
    const issuance = await signer.issue(channel, epoch, ticket);
    const client = new ReadPass(wasm.public_key(), channel, epoch, ticket, issuance);
    try {
      const proof = client.present(7);
      wasm.verify(channel, epoch, 7, proof);
      await native.verify(channel, epoch, 7, proof);
      await assert.rejects(async () => native.verify(channel, epoch, 8, proof), /AUTH/);
      await assert.rejects(async () => native.verify(channel, epoch + 1, 7, proof), /AUTH/);
      await assert.rejects(async () => native.verify(un64(random(65)), epoch, 7, proof), /AUTH/);
      await assert.rejects(async () => native.verify(channel, epoch, 7, proof.slice(1)), /AUTH/);
    } finally {
      client.free();
    }
  }
  const issuance = await native.issue(channel, epoch, ticket);
  const client = new ReadPass(native.public_key(), channel, epoch, ticket, issuance);
  const proofs: Uint8Array[] = [];
  try {
    report.clientPresent = await rate(sample, async (i) => {
      proofs.push(client.present(i));
    });
    assert.equal(new Set(proofs.map(b64)).size, sample);
  } finally {
    client.free();
  }
  // FIFO response framing under overlap, including a failed request.
  const mixed = await Promise.allSettled(
    proofs.slice(0, 32).map((proof, i) => native.verify(channel, epoch, i === 5 ? 4 : i, proof)),
  );
  assert.deepEqual(
    mixed.flatMap((x, i) => (x.status === "rejected" ? [i] : [])),
    [5],
  );
  const bench = async (provider: Issuer) => {
    const verify = await rate(sample, async (i) => {
      await provider.verify(channel, epoch, i, proofs[i]);
    });
    const issue = await rate(sample, async (i) => {
      await provider.issue(channel, epoch + i, ticket);
    });
    const verifyBurst = await rate(
      sample,
      async (i) => {
        await provider.verify(channel, epoch, i, proofs[i]);
      },
      32,
    );
    const issueBurst = await rate(
      sample,
      async (i) => {
        await provider.issue(channel, epoch + i, ticket);
      },
      32,
    );
    return { verify, issue, verifyBurst, issueBurst };
  };
  report.wasm = await bench(wasm);
  report.native = await bench(native);
} finally {
  await native.close();
  wasm.free();
}
await assert.rejects(async () => native.issue(channel, epoch, ticket), /UNAVAILABLE/);
await assert.rejects(
  nativeIssuer("/invalid-path/example/does-not-exist", seed, () => {}),
  /UNAVAILABLE/,
);
report.interoperation = "PASS";
report.overlapAndShutdown = "PASS";
console.log(JSON.stringify(report, null, 2));
