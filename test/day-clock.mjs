// SPDX-License-Identifier: AGPL-3.0-only
// Local trial only. Read a test timestamp from the harness's own private
// directory. Keep real scheduling, no new endpoint and no OS clock changes.
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import assert from "node:assert/strict";

const { MODE, CHANNEL_DATA, BIND } = process.env;
assert.equal(MODE, "local");
assert.equal(BIND, "127.0.0.1");
assert.equal(basename(CHANNEL_DATA), "live");
assert.match(basename(dirname(CHANNEL_DATA)), /^storage-review-/);
const filename = join(dirname(CHANNEL_DATA), "trial-time-ms");
Date.now = () => {
  const time = Number(readFileSync(filename, "utf8"));
  assert(Number.isSafeInteger(time) && time > 0);
  return time;
};
await import("../build/service/server.mjs");
