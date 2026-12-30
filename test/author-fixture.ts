// A disposable publisher, independent of the bundled web clients.
// Pass the public config file as the sole argument. Pipe stdout privately.
import { readFileSync } from "node:fs";
import { create, deliver, invite, publish, setTimer } from "../src/client.ts";
import { connect } from "../src/transport.ts";
import init from "../engine/pkg/sender.js";
import { ensure } from "../src/wire.ts";
await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });
const config = JSON.parse(readFileSync(process.argv[2], "utf8"));
ensure(new URL(config.relay).hostname === "127.0.0.1", "Loopback only");
const rpc = connect(config);
const owner = (await deliver(await create("Test publishing desk"), rpc))!;
const sent = (await deliver(
  await publish(setTimer(owner, 259200), "An independently signed post"),
  rpc,
))!;
process.stdout.write(await invite(sent));
