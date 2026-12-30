// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { randomBytes, randomFillSync } from "node:crypto";
import { b64, un64 } from "../src/wire.ts";

test("URL-safe encoding preserves subarrays and returns exactly sized, unpooled buffers", () => {
  const saved = globalThis.Buffer;
  for (const n of [1, 2, 3, 32, 65, 76, 127, 128, 224, 1024, 4096, 5136, 8191, 8192, 8193, 12288]) {
    const input = new Uint8Array(randomBytes(n + 7)).subarray(3, 3 + n);
    const expected = saved.from(input).toString("base64url");
    for (const fallback of [false, true]) {
      let raw, encoded;
      try {
        if (fallback) Reflect.set(globalThis, "Buffer", undefined);
        encoded = b64(input);
        raw = un64(encoded);
      } finally {
        globalThis.Buffer = saved;
      }
      assert.equal(encoded, expected);
      assert.equal(raw.byteOffset, 0);
      assert.equal(raw.buffer.byteLength, n);
      assert.deepEqual(raw, input);
      randomFillSync(raw);
      assert.equal(b64(input), expected);
    }
  }
});
test("wire decoder requires canonical unpadded base64url on every platform", () => {
  for (const s of [
    "",
    "A",
    "AAAAA",
    "+w",
    "/w",
    "_w==",
    "AA==",
    "AB",
    "_x",
    "_y",
    "AAA ",
    "AAA\n",
    "\u0000",
  ]) {
    assert.throws(() => un64(s));
  }
  assert.deepEqual(un64("_w"), new Uint8Array([255]));
});
