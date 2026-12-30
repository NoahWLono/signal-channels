// Run inside Electron with a fresh --user-data-dir. The application ships
// without this harness or any preload. A separate local service is required.
const { execFileSync } = require("node:child_process");
const { app, powerMonitor } = require("electron");
const { randomBytes } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const assert = require("node:assert/strict");
const connection = readFileSync(process.env.TEST_CONFIG, "utf8");
const phrase = process.env.TEST_STAGE ? readFileSync(0, "utf8") : randomBytes(24).toString("hex");
app.on("browser-window-created", (_, win) => {
  const web = win.webContents;
  const sessionSpellchecking = web.session.isSpellCheckerEnabled();
  assert.equal(sessionSpellchecking, false);
  const run = (js) => web.executeJavaScript(js);
  const ready = async (selector) => {
    for (let i = 0; i < 750; i++) {
      if (await run("!!document.querySelector(" + JSON.stringify(selector) + ")")) return;
      await delay(100);
    }
    throw Error("Timed out at " + selector);
  };
  const write = async (selector, value) => {
    await ready(selector);
    await run(
      "(()=>{let e=document.querySelector(" +
        JSON.stringify(selector) +
        ");e.value=" +
        JSON.stringify(value) +
        ';e.dispatchEvent(new Event("input",{bubbles:true}))})()',
    );
  };
  const click = async (selector) => {
    await ready(selector);
    await run("document.querySelector(" + JSON.stringify(selector) + ").click()");
  };
  web.once("did-finish-load", async () => {
    try {
      await ready(".entry");
      const env = await run("[window.isSecureContext,typeof process,typeof require,location.href]");
      assert.deepEqual(env, [true, "undefined", "undefined", "channellocal://client/index.html"]);
      if (process.env.TEST_STAGE === "reload") {
        assert.equal(await run("document.querySelectorAll('form input[type=password]').length"), 1);
        assert.equal(await run("document.body.innerText.includes('Desktop integration')"), false);
        await write("form input", phrase);
        await click("form button.primary");
        await ready("button.row");
        assert.equal(await run("document.querySelectorAll('button.row').length"), 2);
        assert.equal(await run("document.body.innerText.includes('Desktop integration')"), true);
        await click("button.row");
        await ready(".readonly");
        await ready("article .expiry");
        assert.equal(
          await run("document.querySelector('article .posttext').textContent"),
          "An independently signed post",
        );
        writeFileSync(
          process.env.TEST_REPORT,
          JSON.stringify({ relaunch: "pass", profileStartsLocked: true }),
        );
        app.exit(0);
        return;
      }
      await write("form textarea", connection);
      await write("form label:nth-of-type(2) input", phrase);
      await write("form label:nth-of-type(3) input", phrase);
      await click("form button.primary");
      await click("section.empty button.bare");
      await write("dialog input", "Desktop integration");
      await click("dialog .primary");
      await write(".composer textarea", "Local publishing check");
      await click(".composer button");
      await ready("article footer svg");
      await click("button[aria-label=Lock]");
      await ready(".entry");
      assert.equal(await run("document.body.innerText.includes('Local publishing check')"), false);
      await write("form input", phrase);
      await click("form button.primary");
      await click("button.row");
      await ready("article footer svg");
      assert.equal(
        await run("document.querySelector('article .posttext').textContent"),
        "Local publishing check",
      );
      const code = execFileSync("node", ["test/author-fixture.ts", process.env.TEST_CONFIG], {
        encoding: "utf8",
      });
      await click('button[aria-label="Add a channel"]');
      await click("dialog .action");
      await write("dialog textarea", code);
      await click("dialog button.primary");
      await ready("dialog .key");
      await click("dialog button.primary");
      await ready(".readonly");
      await ready("article .posttext");
      await ready("article .expiry");
      assert.equal(
        await run("document.querySelector('article .posttext').textContent"),
        "An independently signed post",
      );
      assert.equal(await run("document.querySelectorAll('.composer').length"), 0);
      // Exercise the application listener without changing the user's OS.
      powerMonitor.emit("lock-screen");
      assert.equal(win.isDestroyed(), true);
      const results = {
        simulatedSystemLockDestroysWindow: "pass",
        independentTimedPost: "pass",
        independentAuthorReadOnly: "pass",
        version: process.versions.electron,
        platform: process.platform,
        origin: env[3],
        secureContext: true,
        sessionSpellchecking,
        nodeExposed: false,
        publishLockUnlock: "pass",
      };
      console.log(results);
      if (process.env.TEST_REPORT)
        writeFileSync(process.env.TEST_REPORT, JSON.stringify(results, null, 2) + "\n");
      app.exit(0);
    } catch (e) {
      console.error("Desktop smoke check failed", e.name, e.message.slice(0, 110));
      app.exit(1);
    }
  });
});
setTimeout(() => app.exit(2), 240000);
require(resolve(process.env.TEST_MAIN ?? "build/desktop/main.js"));
