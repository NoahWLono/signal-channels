// SPDX-License-Identifier: AGPL-3.0-only
// Optional local test observer. Preload with --import in test/verified.ts.
// No network hooks in the service or clients. Never inspect the HTTP body,
// headers, ticket, channel or fetch error text. Stderr only, outside metrics.
import { channel } from "node:diagnostics_channel";
import { writeSync } from "node:fs";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { isMainThread, workerData } from "node:worker_threads";

if (
  !isMainThread &&
  /^build\/verified-[a-zA-Z0-9]{6}$/.test(workerData?.folder ?? "") &&
  /[\\/]test[\\/]verified\.ts$/.test(process.argv[1] ?? "")
) {
  const starts = new WeakMap();
  const lag = monitorEventLoopDelay({ resolution: 100 });
  let created = 0,
    completed = 0,
    errors = 0,
    slowest = 0;
  lag.enable();
  const log = (kind, fields) => {
    // Synthetic traffic only. Multiple workers may finish out of order.
    try {
      writeSync(2, "Local HTTP " + kind + " " + JSON.stringify(fields) + "\n");
    } catch {
      /* Diagnostic output must not decide test success. */
    }
  };
  const lagMs = () => Math.round(lag.max / 1e6);
  const known = new Set([
    "TimeoutError",
    "AbortError",
    "UND_ERR_ABORTED",
    "UND_ERR_SOCKET",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_BODY_TIMEOUT",
    "UND_ERR_HEADERS_TIMEOUT",
    "EADDRNOTAVAIL",
    "ECONNRESET",
    "ECONNREFUSED",
    "ETIMEDOUT",
    "EPIPE",
    "EMFILE",
  ]);
  channel("undici:request:create").subscribe(({ request }) => {
    if (
      request?.method !== "POST" ||
      request.path !== "/ohttp" ||
      !/^http:\/\/127\.0\.0\.1:\d+$/.test(request.origin)
    )
      return;
    created++;
    starts.set(request, performance.now());
  });
  channel("undici:request:trailers").subscribe(({ request }) => {
    if (!starts.has(request)) return;
    slowest = Math.max(slowest, performance.now() - starts.get(request));
    starts.delete(request);
    completed++;
  });
  channel("undici:request:error").subscribe(({ request, error }) => {
    if (!starts.has(request)) return;
    const durationMs = Math.round(performance.now() - starts.get(request));
    starts.delete(request);
    if (++errors <= 3) {
      const token = [error?.name, error?.code, error?.cause?.code].find((x) => known.has(x));
      log("error", { category: token ?? "other", durationMs, maxLoopDelayMs: lagMs() });
    }
  });
  process.once("exit", () => {
    lag.disable();
    if (created)
      log("totals", {
        created,
        completed,
        errors,
        maxCompletedMs: Math.round(slowest),
        maxLoopDelayMs: lagMs(),
      });
  });
}
