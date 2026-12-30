// SPDX-License-Identifier: AGPL-3.0-only
// Disposable local test entry point only. Count header presence where the
// server receives the request, without recording or writing any values.
import { channel } from "node:diagnostics_channel";
import { writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { resolve, sep } from "node:path";
import assert from "node:assert/strict";
const folder = process.env.CHANNEL_DATA!;
assert(
  process.env.MODE === "local" && folder && resolve(folder).startsWith(resolve("build") + sep),
);
const counts = () => ({
  controlCookies: 0,
  config: 0,
  tunnel: 0,
  cookie: 0,
  referer: 0,
  authorization: 0,
});
const report = { Chromium: counts(), WebKit: counts() };
channel("http.server.request.start").subscribe((value) => {
  const { request: q } = value as { request: IncomingMessage };
  const v = (q.headers["user-agent"] || "").includes("Chrom") ? report.Chromium : report.WebKit;
  if (q.url === "/" && q.headers.cookie?.includes("localMarker=synthetic")) v.controlCookies++;
  if (q.url !== "/config.json" && q.url !== "/ohttp") return;
  if (q.url === "/config.json") v.config++;
  else v.tunnel++;
  for (const name of ["cookie", "referer", "authorization"] as const)
    if (q.headers[name] !== undefined) v[name]++;
});
process.once("exit", () =>
  writeFileSync(resolve(folder, "headers.json"), JSON.stringify(report), { mode: 0o600 }),
);
await import("../src/main.ts");
