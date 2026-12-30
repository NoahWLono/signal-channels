// SPDX-License-Identifier: AGPL-3.0-only
// Render the self-contained engineering worksheet using only checked numbers.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const sample = JSON.parse(readFileSync("evidence/traffic.json", "utf8"));
assert.equal(sample.unit, "bytes");
assert.equal(sample.credentialSeconds, 900);
assert.equal(sample.postsPerPage, 24);
assert.equal(sample.shortTextBytes, 160);
assert.equal(sample.longTextBytes, 4096);
const numbers = {};
for (const field of [
  "issue",
  "empty",
  "short",
  "long",
  "timed",
  "timedLong",
  "page",
  "timedPage",
]) {
  const { request, response } = sample.measurements[field];
  assert([request, response].every((x) => Number.isSafeInteger(x) && x > 0 && x <= 400000));
  numbers[field] = { request, response };
}
const template = readFileSync("scripts/planning.html", "utf8");
let text = template.replace('"SAMPLE_BYTES"', JSON.stringify(numbers));
for (const tag of ["script", "style"]) {
  const nodes = Array.from(
    text.matchAll(new RegExp("<" + tag + ">([\\s\\S]*?)</" + tag + ">", "g")),
  );
  assert.equal(nodes.length, 1);
  const sha = createHash("sha256").update(nodes[0][1].replaceAll("\r\n", "\n")).digest("base64");
  text = text.replace(tag.toUpperCase() + "_HASH", "sha256-" + sha);
}
assert(!text.includes("_HASH") && !text.includes("SAMPLE_BYTES"));
mkdirSync("build", { recursive: true });
writeFileSync("build/Delivery-calculator.html", text);
