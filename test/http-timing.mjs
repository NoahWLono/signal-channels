// SPDX-License-Identifier: AGPL-3.0-only
// Plain local HTTP timing control, without Channels code or encrypted messages.
// A test server pauses its own event loop once. The client runs separately.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { isMainThread, Worker, parentPort, workerData } from "node:worker_threads";

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const body = "local timing control";

async function serve() {
  let timeouts = 0;
  let connections = 0;
  let replies = 0;
  let heldMs;
  const server = createServer(async (req, res) => {
    assert.equal(req.method, "POST");
    let text = "";
    for await (const part of req) text += part;
    assert.equal(text, body);
    replies++;
    res.end(body);
  });
  if (workerData.buffer != null) server.keepAliveTimeoutBuffer = workerData.buffer;
  server.on("connection", () => connections++);
  server.setTimeout(30000, (socket) => {
    timeouts++;
    socket.destroy();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  parentPort.postMessage({
    port: server.address().port,
    timeout: server.keepAliveTimeout,
    buffer: server.keepAliveTimeoutBuffer,
  });
  parentPort.on("message", (msg) => {
    if (msg === "pause") {
      setImmediate(() => {
        parentPort.postMessage("ready");
        const before = performance.now();
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, workerData.ms);
        heldMs = Math.round(performance.now() - before);
      });
    } else {
      assert.equal(msg, "finish");
      server.close();
      server.closeAllConnections();
      parentPort.postMessage({ heldMs, timeouts, connections, replies });
      parentPort.close();
    }
  });
}

async function round(ms, buffer) {
  const worker = new Worker(new URL(import.meta.url), { workerData: { ms, buffer } });
  const ended = once(worker, "exit");
  const [{ port, timeout, buffer: actual }] = await once(worker, "message");
  const request = async () => {
    const r = await fetch("http://127.0.0.1:" + port + "/", {
      method: "POST",
      body,
      signal: AbortSignal.timeout(18000),
      redirect: "error",
    });
    assert.equal(r.status, 200);
    assert.equal(await r.text(), body);
    return "ok";
  };
  try {
    // Always verify complete reply bodies. A single POST follows over an
    // idle connection while the worker is paused in the check phase.
    const first = await request();
    worker.postMessage("pause");
    assert.deepEqual(await once(worker, "message"), ["ready"]);
    const before = performance.now();
    const second = await request().catch((e) => {
      if (
        e.name === "TypeError" &&
        ["ECONNRESET", "UND_ERR_SOCKET", "EPIPE"].includes(e.cause?.code)
      )
        return e.cause.code;
      throw e;
    });
    const elapsed = Math.round(performance.now() - before);
    await new Promise((resolve) => setImmediate(resolve));
    // This is a new request. No automatic replay of a lost write.
    const third = await request();
    worker.postMessage("finish");
    const [counts] = await once(worker, "message");
    assert.deepEqual(await ended, [0]);
    assert.ok(counts.heldMs >= ms - 1);
    assert.ok(counts.replies >= 2 && counts.replies <= 3);
    return {
      pauseMs: ms,
      idleMs: timeout,
      bufferMs: actual,
      first,
      second,
      third,
      elapsedMs: elapsed,
      ...counts,
    };
  } finally {
    await worker.terminate();
  }
}

if (!isMainThread) {
  await serve();
} else {
  const trials = [];
  for (const [ms, buffer] of [
    [0],
    [900],
    [6300],
    [6300, 4000],
    [6300],
    [6300, 4000],
    [6300],
    [6300, 4000],
  ]) {
    trials.push(await round(ms, buffer));
    console.error("Completed timing control", ms, buffer ?? "default");
  }
  console.log(
    JSON.stringify(
      {
        node: process.version,
        undici: process.versions.undici,
        platform: process.platform,
        sourceSHA256: createHash("sha256")
          .update(readFileSync(new URL(import.meta.url)))
          .digest("hex"),
        trials,
        scope:
          "Single-client HTTP/1.1 loopback control with fixed text. The server thread deliberately pauses once before the second POST. The third POST is separate. No channel, proof, TLS, HTTP proxy, production traffic or Node process abort. Results depend on scheduling and socket reuse.",
      },
      null,
      2,
    ),
  );
}
