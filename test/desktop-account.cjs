// SPDX-License-Identifier: AGPL-3.0-only
// This runs under the private Linux test namespace created by desktop_account.py.
// Only use generated fixtures and the upstream test server, never a live account.
const { createRequire } = require("node:module");
const { readFileSync } = require("node:fs");
const { dirname } = require("node:path");
const { randomBytes } = require("node:crypto");
const { createServer } = require("node:net");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const assert = require("node:assert/strict");
// Do not run host actions on a personal display or a non-test installation.
assert.equal(__filename, "/check/exercise.cjs");
assert.equal(process.cwd(), "/host");
assert.equal(process.env.MOCK_TEST, "true");
assert.equal(process.env.HOME, "/tmp/profile");
assert.equal(process.env.DISPLAY, ":72");
assert.deepEqual(Object.keys(require("node:os").networkInterfaces()), ["lo"]);
const host = createRequire("/host/package.json");
const pw = host("playwright");
const expect = host("playwright/test").expect.configure({ timeout: 45000 });
const phrase = () => randomBytes(27).toString("base64url");
const title = "Weekday bulletin";
const posts = [
  "The seed library has reopened.",
  "Short announcement",
  "The next meeting is on Monday.",
];
const clients = [];
const faults = [];
const setupMenus = [];
let controller;
let expectSetup = false;
let replaceProfile;
let switchAccepted = false;
let electronVersion;
let stage = "initialization";
function phase(next) {
  stage = next;
  console.error("STAGE " + stage);
}
const visible = async (fn, seconds = 40) => {
  const stop = Date.now() + seconds * 1000;
  while (Date.now() < stop) {
    if (await fn()) return;
    await delay(150);
  }
  throw Error("timeout");
};
// Retain Playwright's public application handle to select the real File menu.
const launch = pw._electron.launch.bind(pw._electron);
pw._electron.launch = async (options) => {
  const ret = await launch({ ...options, chromiumSandbox: true });
  controller = ret;
  const version = await ret.evaluate(() => process.versions.electron);
  assert.equal(version, host("./package.json").devDependencies.electron);
  electronVersion = version;
  if (expectSetup) {
    await visible(async () => {
      for (const page of ret.windows()) {
        const controls = page.locator(
          expectSetup === "relink"
            ? ".LeftPaneDialog__icon--relink"
            : '[data-testid="EntryPoint--link-button"]',
        );
        if (await controls.isVisible().catch(() => false)) return true;
      }
      return false;
    });
    const availability = await ret.evaluate(({ Menu }) => {
      const menus = Menu.getApplicationMenu()?.items || [];
      return {
        menus: menus.length,
        available: menus.some((m) => m.submenu?.items.some((x) => x.label === "Channels")),
      };
    });
    assert(availability.menus > 0);
    setupMenus.push(availability.available);
    assert(!availability.available);
    if (replaceProfile) {
      // The main app is about to link a different test account. Only accept
      // its standard prompt on the ephemeral profile just unlinked above.
      assert(/^\/tmp\/mock-signal-[A-Za-z0-9]+$/.test(replaceProfile));
      assert.equal(await ret.evaluate(({ app }) => app.getPath("userData")), replaceProfile);
      const page = await ret.firstWindow();
      void (async () => {
        const dialog = page.getByRole("alertdialog").filter({ hasText: "Delete all data?" });
        await dialog
          .getByText(/attempting to link a different Signal account/)
          .waitFor({ timeout: 70000 });
        phase("confirm mock account switch");
        await dialog.getByRole("button", { name: "Continue", exact: true }).click();
        switchAccepted = true;
      })().catch(() => {
        console.error("FAILED replacement prompt");
        process.exit(3);
      });
    }
  }
  return ret;
};
const { Bootstrap } = host("./ts/test-mock/bootstrap.node.ts");
async function startService() {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  const proc = spawn(process.execPath, ["server.mjs"], {
    cwd: "/channels/service",
    env: {
      CHANNEL_DATA: "/tmp/channel-data",
      MODE: "local",
      BIND: "127.0.0.1",
      PORT: String(port),
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const url = "http://127.0.0.1:" + port;
  await visible(async () => {
    assert.equal(proc.exitCode, null);
    const res = await fetch(url + "/healthz").catch(() => null);
    return res?.status === 204;
  });
  const settings = JSON.parse(readFileSync("/tmp/channel-data/connection.json", "utf8"));
  assert.equal(settings.relay, url + "/ohttp");
  return { proc, settings };
}
async function start(role, prior, relinkFolder) {
  const bootstrap = prior?.bootstrap ?? new Bootstrap({ contactCount: 0, linkedDevices: 1 });
  const state = prior ?? { bootstrap, role, passphrase: phrase() };
  if (!prior) {
    clients.push(state);
    await bootstrap.init();
  }
  expectSetup = relinkFolder ? "relink" : !prior;
  phase(role + (relinkFolder ? " relink" : prior ? " restart" : " link"));
  const app = relinkFolder
    ? await bootstrap.link({ extraConfig: { storagePath: relinkFolder } })
    : prior
      ? await bootstrap.startApp()
      : await bootstrap.link();
  const page = await app.getWindow();
  await app.waitUntilLoaded();
  state.page = page;
  state.app = app;
  state.control = controller;
  state.main = await controller.browserWindow(page);
  assert.equal(
    await controller.evaluate(({ app }) => app.getPath("userData")),
    relinkFolder ?? dirname(bootstrap.logsDir),
  );
  await visible(() =>
    controller.evaluate(
      ({ Menu }) =>
        Menu.getApplicationMenu()
          ?.items.flatMap((m) => m.submenu?.items || [])
          .filter((x) => x.label === "Channels").length === 1,
    ),
  );
  return state;
}
async function select(state) {
  await state.control.evaluate(({ Menu, BrowserWindow }) => {
    const row = Menu.getApplicationMenu().items.find((m) =>
      m.submenu?.items.some((x) => x.label === "Channels"),
    );
    const item = row?.submenu?.items?.[0];
    if (!item || item.label !== "Channels" || !item.enabled || !item.visible)
      throw Error("Channels menu missing");
    item.click(undefined, BrowserWindow.getFocusedWindow(), {});
  });
}
async function open(state, service, first) {
  phase(state.role + " menu");
  await select(state);
  const pages = () => state.control.windows().filter((p) => p.url().startsWith("channellocal://"));
  await visible(() => pages().length === 1);
  const page = pages()[0];
  assert.equal(page.url(), "channellocal://client/index.html");
  page.setDefaultTimeout(40000);
  page.on("pageerror", () => faults.push("page"));
  page.on("request", (req) => {
    if (!/^https?:/.test(req.url())) return;
    if (req.url() !== service.settings.relay || !["POST", "OPTIONS"].includes(req.method()))
      faults.push("endpoint");
    if (req.method() === "POST") {
      const h = req.headers();
      if (h["content-type"] !== "message/ohttp-req" || h.authorization || h.cookie || h.referer)
        faults.push("header");
      const bytes = req.postDataBuffer();
      if (!bytes || posts.some((p) => bytes.includes(Buffer.from(p)))) faults.push("body");
      state.requests = (state.requests ?? 0) + 1;
    }
  });
  await page.locator(".entry").waitFor();
  const handle = await state.control.browserWindow(page);
  const identity = await handle.evaluate((win) => {
    const opts = win.webContents.getLastWebPreferences();
    if (
      !opts.sandbox ||
      !opts.contextIsolation ||
      opts.nodeIntegration ||
      opts.preload ||
      opts.webviewTag ||
      opts.devTools
    )
      throw Error("unexpected web preferences");
    return win.id;
  });
  assert(
    await state.control.evaluate(({ BrowserWindow }, id) => {
      const win = BrowserWindow.fromId(id);
      const others = BrowserWindow.getAllWindows().filter((other) => other.id !== id);
      return (
        others.length > 0 &&
        others.every((other) => other.webContents.session !== win.webContents.session)
      );
    }, identity),
  );
  assert(
    await page.evaluate(
      () =>
        window.isSecureContext &&
        typeof require === "undefined" &&
        typeof process === "undefined" &&
        typeof window.SignalCI === "undefined" &&
        typeof window.Signal === "undefined",
    ),
  );
  await select(state);
  assert.equal(pages().length, 1);
  assert.equal(await handle.evaluate((win) => win.id), identity);
  phase(state.role + (first ? " setup" : " unlock"));
  if (first) {
    await page.locator("form textarea").fill(JSON.stringify(service.settings));
    const pass = page.locator("input[type=password]");
    assert.equal(await pass.count(), 2);
    for (let i = 0; i < 2; i++) await pass.nth(i).fill(state.passphrase);
    await click(page, "Continue");
    await page.getByRole("button", { name: "Add a channel", exact: true }).waitFor();
  } else {
    await page.getByText("Welcome back").waitFor();
    assert.equal(await page.locator("article,.row,.composer,.readonly").count(), 0);
    await page.evaluate((values) => {
      window.testExpired = false;
      const check = new MutationObserver(() => {
        if (document.body.textContent.includes(values[1])) window.testExpired = true;
      });
      check.observe(document.getElementById("app"), {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }, posts);
    await page.locator("input[type=password]").fill(state.passphrase);
    await click(page, "Unlock");
    if (state.unsubscribed)
      await page.getByRole("button", { name: "Add a channel", exact: true }).waitFor();
    else await page.locator("button.row").click();
  }
  state.active = page;
  return page;
}
const click = (p, name) =>
  p.getByRole("button", { name, exact: true }).filter({ visible: true }).first().click();
async function publish(p, unit, duration, body) {
  phase("publish " + unit);
  await click(p, "Channel details");
  await p.getByRole("button", { name: "Disappearing messages" }).click();
  await p
    .getByRole("combobox", { name: "Disappear after", exact: true })
    .selectOption({ label: "Custom time" });
  await p.getByRole("combobox", { name: "Unit", exact: true }).selectOption({ label: unit });
  await p.getByLabel("Duration", { exact: true }).fill(String(duration));
  await click(p, "Save timer");
  await p.locator(".composer textarea").fill(body);
  await click(p, "Publish");
  await expect(p.locator(".posttext").last()).toHaveText(body, { timeout: 45000 });
  await p.locator("article footer").last().locator("svg").waitFor();
}
async function verify(p, indices) {
  await expect(p.locator("article .posttext")).toHaveText(
    indices.map((i) => posts[i]),
    { timeout: 45000 },
  );
  await p.locator(".readonly").waitFor();
  assert.equal(await p.locator("article .expiry").count(), indices.length);
  assert.equal(await p.locator(".composer,[role='alert']").count(), 0);
  assert(!(await p.evaluate(() => !!window.testExpired)));
}
async function count(p, n) {
  await click(p, "Channel details");
  await p.getByText(n === 1 ? "1 subscription" : "0 subscriptions", { exact: false }).waitFor();
  const fingerprint = await p.locator("dialog .key code").innerText();
  assert(fingerprint.length >= 32);
  await p.keyboard.press("Escape");
  await p.locator("dialog").waitFor({ state: "hidden" });
  return fingerprint;
}
async function unlink(state) {
  phase("unlink " + state.role);
  const { phone, desktop, server } = state.bootstrap;
  const closing = state.active;
  assert(!closing.isClosed());
  await state.app.unlink();
  await state.app.waitForUnlink();
  await visible(() => closing.isClosed());
  await phone.unlink(desktop);
  await server.removeDeviceByServiceId(desktop.aci, desktop.deviceId);
  await visible(() =>
    state.control.evaluate(({ Menu }) => {
      const menus = Menu.getApplicationMenu()?.items || [];
      return (
        menus.length > 0 && !menus.some((m) => m.submenu?.items.some((x) => x.label === "Channels"))
      );
    }),
  );
  await state.app.close();
}
async function main() {
  phase("starting services");
  const svc = await startService();
  try {
    const writer = await start("publisher");
    const reader = await start("reader");
    assert.notEqual(writer.control, reader.control);
    const a = await open(writer, svc, true);
    const b = await open(reader, svc, true);
    phase("new channel");
    await click(a, "Create a channel");
    await a.locator("dialog input").fill(title);
    await click(a, "Create channel");
    await a.getByRole("button", { name: "Invite followers", exact: true }).waitFor();
    await publish(a, "Days", 3, posts[0]);
    phase("share invitation");
    const fingerprint = await count(a, 0);
    await click(a, "Invite followers");
    await visible(async () =>
      (await a.locator("dialog textarea").inputValue()).startsWith("channels:1:"),
    );
    const code = await a.locator("dialog textarea").inputValue();
    await click(a, "Cancel");
    phase("follow");
    await click(b, "Follow with invite");
    await b.locator("dialog textarea").fill(code);
    await click(b, "Check invitation");
    assert.equal(await b.locator("dialog .key code").innerText(), fingerprint);
    await click(b, "Follow channel");
    await verify(b, [0]);
    assert.equal(await count(a, 1), fingerprint);
    await publish(a, "Minutes", 1, posts[1]);
    const observed = Date.now();
    await click(b, "Refresh posts");
    await verify(b, [0, 1]);
    phase("hide host");
    await reader.main.evaluate((win) => win.hide());
    await visible(() => b.isClosed());
    assert(Date.now() - observed < 60000);
    await reader.main.evaluate((win) => win.show());
    await publish(a, "Days", 3, posts[2]);
    phase("wait through expiration");
    await delay(Math.max(0, observed + 65000 - Date.now()));
    let r = await open(reader, svc, false);
    await click(r, "Refresh posts");
    await verify(r, [0, 2]);
    phase("check host screens");
    for (const profile of clients)
      assert(
        await profile.page.evaluate(
          (markers) => !markers.some((k) => document.body.textContent.includes(k)),
          [title, ...posts],
        ),
      );
    phase("quit reader");
    await reader.app.close();
    await start("reader", reader);
    r = await open(reader, svc, false);
    await click(r, "Refresh posts");
    await verify(r, [0, 2]);
    phase("unsubscribe");
    await click(r, "Channel details");
    await click(r, "Unfollow everywhere");
    await click(r, "Unfollow everywhere");
    await expect(r.locator("button.row")).toHaveCount(0, { timeout: 35000 });
    assert.equal(await count(a, 0), fingerprint);
    const profile = dirname(reader.bootstrap.logsDir);
    reader.unsubscribed = true;
    await unlink(reader);
    await start("reader", reader, profile);
    const relinked = await open(reader, svc, false);
    assert.equal(await relinked.locator("button.row").count(), 0);
    await unlink(reader);
    replaceProfile = profile;
    const next = await start("replacement", undefined, profile);
    assert(switchAccepted);
    assert.notEqual(reader.bootstrap.phone.device.aci, next.bootstrap.phone.device.aci);
    const fresh = await open(next, svc, true);
    assert.equal(await fresh.locator("button.row").count(), 0);
    assert(setupMenus.length === 4 && setupMenus.every((x) => !x));
    assert(writer.requests > 0 && reader.requests > 0);
    assert.deepEqual(faults, []);
    phase("shut down");
    await next.app.close();
    await writer.app.close();
    return {
      node: process.version,
      electron: electronVersion,
      mockLinkedProfiles: 2,
      syntheticAccounts: 3,
      linkScreenChecks: setupMenus.length,
      signInMenusAbsent: true,
      menuAfterLink: true,
      reusedWindow: true,
      partitionSeparate: true,
      sandboxed: true,
      fingerprintMatched: true,
      subscriptionCounts: [0, 1, 0],
      timersSeconds: [259200, 60, 259200],
      beforeHide: [0, 1],
      mainWindowHideClosedChannels: true,
      lockedOnReopen: true,
      lockedOnRestart: true,
      afterReopen: [0, 2],
      afterAppRestart: [0, 2],
      expiredTextObservedAfterUnlock: false,
      readOnly: true,
      visibleHostPostMarkers: 0,
      requests: { publisher: writer.requests, reader: reader.requests },
      unlinkClosedAndHidMenu: 2,
      passphraseRequiredOnSameAccountRelink: true,
      confirmedAccountSwitch: true,
      freshSetupForReplacement: true,
      issues: 0,
    };
  } finally {
    for (const { bootstrap } of clients) await bootstrap.teardown();
    if (svc.proc.exitCode === null) {
      const exit = once(svc.proc, "exit");
      svc.proc.kill("SIGTERM");
      await exit;
    }
  }
}
main().then(
  (result) => {
    console.log("RESULT " + JSON.stringify(result));
    process.exit(0);
  },
  () => {
    console.error("FAILED " + stage);
    process.exit(1);
  },
);
setTimeout(() => process.exit(2), 755000);
