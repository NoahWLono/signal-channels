// SPDX-License-Identifier: AGPL-3.0-only
// Local-only test process. Loads the built standalone app in a fresh profile.
const { app } = require("electron");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const { existsSync, readFileSync, writeFileSync, renameSync } = require("node:fs");
const { resolve, join } = require("node:path");
const root = process.env.CHANNEL_IDLE_TEST;
assert(root && root.startsWith(resolve("build/storage-review-")));
const { connection, passphrase, invitation, bodies } = JSON.parse(
  readFileSync(join(root, "case.json"), "utf8"),
);
const [first, minute, later, after] = bodies;
assert(/^http:\/\/127\.0\.0\.1:\d+\/ohttp$/.test(connection.relay));
const watch = readFileSync("test/idle-watch.js", "utf8").trim().replace(/;$/, "");
const signal = (key, result = true) => {
  const dest = join(root, key + ".json");
  writeFileSync(dest + ".tmp", JSON.stringify(result), { flag: "wx", mode: 0o600 });
  renameSync(dest + ".tmp", dest);
};
let phase = "launch";
async function until(name, test, seconds = 75, poll = 150) {
  phase = name;
  const end = performance.now() + seconds * 1000;
  while (performance.now() < end) {
    if (await test()) return;
    await delay(poll);
  }
  throw Error("deadline");
}
const command = (name, seconds = 100) =>
  until(name, () => existsSync(join(root, name + ".go")), seconds, 250);
app.on("browser-window-created", (_, win) => {
  const web = win.webContents;
  const run = (code) => web.executeJavaScript(code);
  const ready = (selector) =>
    until(selector, () => run("!!document.querySelector(" + JSON.stringify(selector) + ")"));
  const click = async (selector) => {
    await ready(selector + ":not(:disabled)");
    await run("document.querySelector(" + JSON.stringify(selector) + ").click()");
  };
  const fill = async (selector, value) => {
    await ready(selector);
    await run(
      "(()=>{let e=document.querySelector(" +
        JSON.stringify(selector) +
        ");e.value=" +
        JSON.stringify(value) +
        ";e.dispatchEvent(new Event('input',{bubbles:true}))})()",
    );
  };
  const match = async (values) => {
    await ready(".readonly");
    const actual = "Array.from(document.querySelectorAll('article .posttext'),p=>p.textContent)";
    await until("posts " + values.length, () =>
      run("JSON.stringify(" + actual + ")===" + JSON.stringify(JSON.stringify(values))),
    );
    assert(await run("!document.querySelector('.composer,[role=alert]')"));
  };
  const unlock = async () => {
    await fill("form input", passphrase);
    await click("form button.primary");
    await click("button.row");
  };
  const hiddenLock = async () => {
    await run(
      "window.testHidden={};document.addEventListener('visibilitychange',()=>{if(document.hidden){testHidden.since=performance.now()}else testHidden.shown=true});const w=new MutationObserver(()=>{if(document.querySelector('.entry')&&testHidden.since){testHidden.ms=Math.round(performance.now()-testHidden.since);w.disconnect()}});w.observe(document.getElementById('app'),{childList:true,subtree:true})",
    );
    win.hide();
    assert(!win.isVisible());
    await delay(54000);
    win.show();
    await ready(".entry");
    await until("visible again", () => run("!document.hidden&&testHidden.shown"));
    const elapsed = await run("testHidden.ms");
    assert(elapsed >= 44900 && elapsed < 65000);
    assert(await run("!document.querySelector('article,.readonly,.row,.composer,textarea')"));
    return elapsed;
  };
  let posts = 0,
    unexpected = 0;
  web.session.webRequest.onBeforeSendHeaders((details, done) => {
    if (/^https?:/.test(details.url)) {
      const names = Object.keys(details.requestHeaders).map((x) => x.toLowerCase());
      if (
        details.url !== connection.relay ||
        !["OPTIONS", "POST"].includes(details.method) ||
        names.some((h) => ["authorization", "cookie", "referer"].includes(h))
      )
        unexpected++;
      if (details.method === "POST") posts++;
    }
    done({});
  });
  web.once("did-finish-load", async () => {
    try {
      await ready(".entry");
      assert(
        await run("isSecureContext&&typeof require==='undefined'&&typeof process==='undefined'"),
      );
      await fill("form textarea", JSON.stringify(connection));
      await fill("form label:nth-of-type(2) input", passphrase);
      await fill("form label:nth-of-type(3) input", passphrase);
      await click("form button.primary");
      await click("button[aria-label='Add a channel']");
      await click("dialog .action");
      await fill("dialog textarea", invitation);
      await click("dialog button.primary");
      await ready("dialog .key");
      await click("dialog button.primary");
      await match([first]);
      signal("joined");
      await command("minute");
      await click("button[aria-label='Refresh posts']");
      await match([first, minute]);
      const start = posts;
      await run("(" + watch + ")(" + JSON.stringify([first, minute, later]) + ")");
      signal("idle");
      await until("inactivity lock", () => run("!!testIdle.locked"), 345, 1000);
      const timing = await run("testIdle");
      const before = posts;
      signal("locked", timing);
      await command("resume", 315);
      const quiet = posts - before;
      assert.equal(quiet, 0);
      await unlock();
      await click("button[aria-label='Refresh posts']");
      await match([first, later, after]);
      const resumed = posts - before;
      assert(resumed >= 2);
      phase = "window hidden";
      const hiddenLockMs = await hiddenLock();
      await unlock();
      await match([first, later, after]);
      assert.equal(unexpected, 0);
      signal("result", {
        version: process.versions.electron,
        timing,
        idleRequests: before - start,
        lockedRequests: quiet,
        requestsAfterUnlock: resumed,
        hiddenLockMs,
        unexpectedRequests: unexpected,
      });
      app.exit(0);
    } catch {
      console.error("Desktop idle check stopped during", phase);
      app.exit(1);
    }
  });
});
setTimeout(() => app.exit(2), 1000000);
require(resolve("build/desktop/main.js"));
