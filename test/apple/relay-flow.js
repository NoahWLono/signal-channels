// SPDX-License-Identifier: AGPL-3.0-only
// Identical browser-side checks in a temporary iOS Simulator XCTest and
// in WebKitGTK. The test driver calls this after loading the unmodified app.
async function exerciseRelay(serialized) {
  const { connection, invitation, expected, phrase, reopen } = JSON.parse(serialized);
  if (
    !/^https:\/\/127\.0\.0\.1:\d+\/ohttp$/.test(connection.relay) ||
    self.origin !== "https://channels.local.invalid" ||
    !isSecureContext
  )
    return "origin";
  const find = (selector) => document.querySelector(selector);
  const all = (selector) => Array.from(document.querySelectorAll(selector));
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let stage = "entry";
  const waitFor = async (predicate) => {
    for (let n = 0; n < 800; ++n) {
      const found = predicate();
      if (found) return found;
      // The outbox shows a disabled retry control while an operation is in flight.
      if (find('[role="alert"]')?.textContent) throw Error();
      await delay(75);
    }
    throw Error();
  };
  const click = async (target) => {
    const button = await waitFor(() => {
      const node = typeof target === "string" ? find(target) : target();
      return node && !node.disabled && node;
    });
    button.click();
    await delay(30);
  };
  const edit = async (selector, value, index = 0) => {
    const control = await waitFor(() => all(selector)[index]);
    control.value = value;
    const type = control.tagName === "SELECT" ? "change" : "input";
    control.dispatchEvent(new Event(type, { bubbles: true }));
    await delay(30);
  };
  const named = (label) =>
    click(() => all("dialog button").find((button) => button.textContent.trim().startsWith(label)));
  const timer = async (amount, unit, summary) => {
    await click('[aria-label="Channel details"]');
    await named("Disappearing messages");
    await edit("dialog select", "-1");
    await edit(".timerFields select", String(unit));
    await edit(".timerFields input", String(amount));
    await named("Save timer");
    await waitFor(() => !find("dialog") && find(".timerLink")?.textContent.includes(summary));
  };
  const send = async (body, count) => {
    await edit(".composer textarea", body);
    await click(".composer button");
    await waitFor(
      () =>
        all("article footer svg").length === count &&
        all("article .expiry").length === count &&
        all("article .posttext").at(-1)?.textContent === body,
    );
  };
  const lock = async () => {
    await click('[aria-label="Lock"]');
    await waitFor(
      () =>
        find("main.entry") &&
        !find(".workspace") &&
        find("form input[type=password]")?.value === "",
    );
  };
  const title = "Local WebKit updates";
  const durable = "Three-day update";
  const brief = "One-minute update";
  const passwords = "form input[type=password]";
  let exposed = false;
  const observe = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (
        [...m.addedNodes].some((node) => node.textContent?.includes(brief)) ||
        m.target.textContent?.includes(brief)
      )
        exposed = true;
    }
  });
  try {
    await waitFor(() => find("main.entry"));
    if (all(passwords).length !== (reopen ? 1 : 2) || find("article")) return "wrong-profile";
    if (reopen) {
      observe.observe(document.body, { childList: true, subtree: true, characterData: true });
    } else {
      await edit("form textarea", JSON.stringify(connection));
      await edit(passwords, phrase, 1);
    }
    await edit(passwords, phrase);
    await click("form button.primary");
    await waitFor(() => find("main.workspace"));
    if (!reopen) {
      stage = "follow";
      await click('[aria-label="Add a channel"]');
      await named("Follow with invite");
      await edit("dialog textarea", invitation);
      await named("Check invitation");
      await named("Follow channel");
      await waitFor(() => find(".readonly") && find("article .expiry"));
      if (find(".composer") || find("article .posttext").textContent !== expected) return "read";
      stage = "create";
      await click('[aria-label="Back to channels"]');
      await click('[aria-label="Add a channel"]');
      await named("Create a channel");
      await edit("dialog input", title);
      await named("Create channel");
      await waitFor(() => find('[aria-label="Invite followers"]'));
      stage = "long-timer";
      await timer(3, 86400, "3 days");
      await send(durable, 1);
      stage = "short-timer";
      await timer(1, 60, "1 minute");
      await send(brief, 2);
    } else {
      stage = "after-expiry";
      await waitFor(() => all("button.row").length === 2);
      await click(() => all("button.row").find((row) => row.textContent.includes(title)));
      await waitFor(() => find(".composer") && find("article .expiry"));
      if (
        all("article").length !== 1 ||
        find(".posttext").textContent !== durable ||
        !find(".timerLink").textContent.includes("1 minute")
      )
        return stage;
      stage = "publish-after-expiry";
      await timer(3, 86400, "3 days");
      await send("Update after expiry", 2);
      if (exposed) return "expired-text-visible";
    }
    stage = "relock";
    await lock();
    return "pass";
  } catch {
    return stage;
  } finally {
    observe.disconnect();
  }
}
