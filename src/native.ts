// SPDX-License-Identifier: AGPL-3.0-only
// Gateway-only adapter to an explicitly configured, locally built native
// issuer. Client-side and gateway-only dependencies must remain separate.
import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { ReadIssuer } from "../engine/pkg/sender.js";
import { ensure, b64, un64, token, Failure } from "./wire.ts";
import type { Issuer } from "./access.ts";

type Waiter = {
  done: (s: string) => void;
  fail: (e: Error) => void;
  timeout: NodeJS.Timeout;
};
export async function nativeIssuer(
  path: string,
  seed: string,
  failed: () => void,
): Promise<Issuer & { close: () => Promise<void> }> {
  token(seed);
  ensure(isAbsolute(path), "A native issuer must have an absolute executable path");
  const child = spawn(path, [], {
    stdio: ["pipe", "pipe", "ignore"],
    env: {},
    windowsHide: true,
    shell: false,
  });
  const queue: Waiter[] = [];
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  let partial = "",
    closing = false,
    ready = false;
  function stop(error: boolean) {
    if (closing) return;
    closing = true;
    for (const entry of queue.splice(0)) {
      clearTimeout(entry.timeout);
      entry.fail(new Failure("UNAVAILABLE"));
    }
    child.stdin.destroy();
    child.stdout.destroy();
    child.kill();
    if (error && ready) failed();
  }
  const broken = () => stop(true);
  child.once("error", broken);
  child.once("exit", broken);
  child.stdin.on("error", broken);
  child.stdout.on("error", broken);
  child.stdout.setEncoding("ascii");
  child.stdout.on("data", (chunk: string) => {
    partial += chunk;
    while (!closing) {
      const split = partial.indexOf("\n");
      if (split < 0) {
        if (partial.length >= 4096) broken();
        return;
      }
      if (split >= 4096 || !queue.length) return broken();
      const response = partial.slice(0, split);
      partial = partial.slice(split + 1);
      const next = queue.shift()!;
      clearTimeout(next.timeout);
      if (response === "invalid") next.fail(new Failure("AUTH"));
      else next.done(response);
    }
  });
  function exchange(value: unknown) {
    const line = JSON.stringify(value) + "\n";
    ensure(!closing && queue.length < 256 && line.length <= 4096, "UNAVAILABLE");
    return new Promise<string>((done, fail) => {
      queue.push({ done, fail, timeout: setTimeout(broken, 10000) });
      child.stdin.write(line, "ascii");
    });
  }
  try {
    // Require identical serialized keys before admitting the first request.
    const check = new ReadIssuer(un64(seed));
    const pub = check.public_key();
    check.free();
    ensure((await exchange({ seed })) === b64(pub), "Native issuer key mismatch");
    ready = true;
    return {
      public_key: () => pub,
      async issue(key, epoch, ticket) {
        const proof = await exchange({ op: "issue", key: b64(key), epoch, ticket: b64(ticket) });
        ensure(proof.length <= 2731, "UNAVAILABLE");
        return un64(proof);
      },
      async verify(key, epoch, cursor, proof) {
        const result = await exchange({
          op: "verify",
          key: b64(key),
          epoch,
          cursor,
          proof: b64(proof),
        });
        ensure(result === "valid", "AUTH");
      },
      close: () => {
        stop(false);
        return closed;
      },
    };
  } catch (e) {
    stop(false);
    throw e;
  }
}
