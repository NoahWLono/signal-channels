// Used by scale.ts on a disposable database with exactly one remaining slot.
import { parentPort, workerData } from "node:worker_threads";
import { Store } from "../src/store.ts";
const { path, key, grant, pass, fence } = workerData;
const store = new Store(path);
const gate = new Int32Array(fence);
parentPort!.postMessage("ready");
Atomics.wait(gate, 0, 0, 60000);
try {
  const result = await store.dispatch({ op: "join", key, grant, pass, at: Date.now(), from: 0 });
  parentPort!.postMessage("ok" in result && result.ok ? "admitted" : "unexpected");
} catch (e) {
  parentPort!.postMessage(e instanceof Error ? e.message : "unexpected");
} finally {
  store.close();
}
