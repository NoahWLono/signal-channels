// SPDX-License-Identifier: AGPL-3.0-only
// Launch the built Electron app from test/linked.py. The harness and disposable
// device transfer are never copied into the app. Report only aggregates.
const { app } = require("electron");
const { readFileSync, writeFileSync, existsSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const assert = require("node:assert/strict");

const folder = process.env.CHANNEL_LINKED_FIXTURE;
const stage = process.env.CHANNEL_LINKED_STAGE;
const json = (name) => JSON.parse(readFileSync(join(folder, name + ".json"), "utf8"));
const signal = (name, data) =>
  writeFileSync(join(folder, name + ".json"), JSON.stringify(data), { flag: "wx", mode: 0o600 });
const { passphrase, connection, first, expiring, last } = json("parameters");
assert(stage === "link" || stage === "reopen");
assert(/^https:\/\/127\.0\.0\.1:\d+\/ohttp$/.test(connection.relay));
let progress = "startup";

async function until(predicate, step, seconds = 80) {
  progress = step;
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    if (await predicate()) return;
    await delay(120);
  }
  throw new Error("timeout");
}

app.on("browser-window-created", (_, win) => {
  const web = win.webContents;
  const run = (js) => web.executeJavaScript(js);
  const evalElement = (selector, code) =>
    run("((e) => e && (" + code + "))(document.querySelector(" + JSON.stringify(selector) + "))");
  const ready = (selector) => until(() => evalElement(selector, "!e.disabled"), "wait " + selector);
  const click = async (selector) => {
    await ready(selector);
    await evalElement(selector, "e.click(), true");
  };
  const fill = async (selector, value) => {
    await ready(selector);
    await evalElement(
      selector,
      "e.value=" + JSON.stringify(value) + ",e.dispatchEvent(new Event('input',{bubbles:true}))",
    );
  };
  const match = async (posts) => {
    const actual = "Array.from(document.querySelectorAll('article .posttext'), p=>p.textContent)";
    await until(
      () => run("JSON.stringify(" + actual + ") === " + JSON.stringify(JSON.stringify(posts))),
      "ordered delivery " + posts.length,
    );
    assert.equal(await run("document.querySelectorAll('article .expiry').length"), posts.length);
    assert(
      await run("!!document.querySelector('.readonly') && !document.querySelector('.composer')"),
    );
    assert.equal(await run("document.querySelectorAll('[role=alert]').length"), 0);
  };
  let posts = 0;
  let failed = 0;
  // The production onBeforeRequest filter remains in place.
  web.session.webRequest.onBeforeSendHeaders((details, complete) => {
    if (/^https?:/.test(details.url)) {
      const headers = Object.fromEntries(
        Object.entries(details.requestHeaders).map(([k, v]) => [k.toLowerCase(), v]),
      );
      if (details.url !== connection.relay || !["OPTIONS", "POST"].includes(details.method))
        failed++;
      if (headers.cookie || headers.authorization || headers.referer) failed++;
      if (details.method === "POST") {
        if (headers["content-type"] !== "message/ohttp-req") failed++;
        posts++;
      }
    }
    complete({});
  });
  web.once("did-finish-load", async () => {
    try {
      await ready(".entry");
      assert(
        await run(
          "isSecureContext && typeof require==='undefined' && typeof process==='undefined'",
        ),
      );
      assert.equal(web.session.isSpellCheckerEnabled(), false);
      if (stage === "link") {
        const transfer = json("transfer");
        await fill("form textarea", JSON.stringify(connection));
        await fill("form label:nth-of-type(2) input", passphrase);
        await fill("form label:nth-of-type(3) input", passphrase);
        await click("form button.primary");
        await click('button[aria-label="Add a channel"]');
        await ready("dialog .action, dialog button");
        progress = "choose link";
        assert(
          await run(
            "Array.from(document.querySelectorAll('dialog button')).some(e=>e.textContent.includes('Link a subscription') && (e.click(),true))",
          ),
        );
        await fill("dialog textarea", transfer.packet);
        await fill("dialog input", transfer.code);
        await click("dialog .primary");
        await match([first]);
        await click('button[aria-label="Refresh posts"]');
        await until(() => posts >= 2, "credential and page");
        await ready('button[aria-label="Refresh posts"]');
        signal("ready", true);
        await until(() => existsSync(join(folder, "published")), "wait for next publish");
        await click('button[aria-label="Refresh posts"]');
        await match([first, expiring]);
        await ready('button[aria-label="Refresh posts"]');
        await click('button[aria-label="Lock"]');
        await ready(".entry");
        assert.equal(await run("document.querySelectorAll('article').length"), 0);
      } else {
        assert.equal(await run("document.querySelectorAll('form input[type=password]').length"), 1);
        // Observe the entire unlock, including the initial conversation list,
        // so an expired row that flashes before refresh also fails the check.
        await run(
          "(() => { const stale = " +
            JSON.stringify(expiring) +
            "; window.staleShown = false; " +
            "new MutationObserver(() => {if(document.body.textContent.includes(stale)) window.staleShown = true;})" +
            ".observe(document.body, {subtree:true,childList:true,characterData:true}); return true; })()",
        );
        await fill("form input", passphrase);
        await click("form button.primary");
        await click("button.row");
        await click('button[aria-label="Refresh posts"]');
        await match([first, last]);
        assert.equal(await run("window.staleShown"), false);
      }
      assert.equal(failed, 0);
      assert(posts >= 2);
      signal("result-" + stage, {
        stage,
        electron: process.versions.electron,
        encryptedRequests: posts,
        readOnly: true,
        matchingOrderedPosts: 2,
        ...(stage === "reopen"
          ? { lockedAtStart: true, expiredTextObserved: false }
          : { lockedBeforeExit: true }),
      });
      app.quit();
    } catch (error) {
      // Never log test invitation fragments, profile data, headers or messages.
      console.error("Linked desktop check stopped at", progress, error.name);
      app.exit(1);
    }
  });
});
setTimeout(() => app.exit(2), 360_000).unref();
require(resolve("build/desktop/main.js"));
