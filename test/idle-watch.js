// SPDX-License-Identifier: AGPL-3.0-only
// Called with a three-day post and a one-minute post already visible.
// Observe DOM transitions and real elapsed time without overriding app clocks.
([first, minute, later]) => {
  const posts = () =>
    Array.from(document.querySelectorAll("article .posttext"), (p) => p.textContent);
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const result = {
    expired: null,
    delivered: null,
    locked: null,
    activity: 0,
    hidden: 0,
    errors: 0,
  };
  if (
    JSON.stringify(posts()) !== JSON.stringify([first, minute]) ||
    document.hidden ||
    !document.querySelector(".readonly")
  )
    throw Error("unexpected initial state");
  // One last nonprinting keydown for all clients. No further input until the lock.
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
  function activity() {
    result.activity++;
  }
  function visibility() {
    if (document.hidden) result.hidden++;
  }
  window.addEventListener("pointerdown", activity);
  window.addEventListener("keydown", activity);
  document.addEventListener("visibilitychange", visibility);
  const watch = new MutationObserver(() => {
    if (document.querySelector("[role=alert], .composer")) result.errors++;
    const items = posts();
    if (items.length === 1 && items[0] === first && result.expired === null)
      result.expired = elapsed();
    if (items.length === 2 && items[0] === first && items[1] === later && result.delivered === null)
      result.delivered = elapsed();
    if (document.querySelector(".entry")) {
      result.locked = elapsed();
      if (
        items.length ||
        [first, minute, later].some((p) => document.body.textContent.includes(p)) ||
        document.querySelector(".row,.composer,textarea,.readonly")
      )
        result.errors++;
      watch.disconnect();
      window.removeEventListener("pointerdown", activity);
      window.removeEventListener("keydown", activity);
      document.removeEventListener("visibilitychange", visibility);
    }
  });
  watch.observe(document.querySelector("#app"), {
    childList: true,
    subtree: true,
    characterData: true,
  });
  window.testIdle = result;
};
