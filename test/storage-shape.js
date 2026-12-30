// SPDX-License-Identifier: AGPL-3.0-only
// Executed only in a disposable, locked test page. Return the shape of the
// application storage, cache digests and a one-way change marker for the test.
// Never export a browser database, the contents of a vault, or passphrases.
async (markers) => {
  const check = (ok) => {
    if (!ok) throw Error("Unexpected application storage or locked document");
  };
  const digest = async (bytes) =>
    Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
  check(!document.querySelector("article,.posttext,.composer,button.row"));
  check(Array.from(document.querySelectorAll("input,textarea")).every((el) => !el.value));
  check(!localStorage.length && !sessionStorage.length && !document.cookie);
  const databases = await indexedDB.databases();
  check(databases.length === 1 && databases[0].name === "channels.1.vault");
  const request = (query) =>
    new Promise((resolve, reject) => {
      query.onerror = () => reject(Error("Storage operation failed"));
      query.onsuccess = () => resolve(query.result);
    });
  const db = await request(indexedDB.open(databases[0].name));
  let record;
  try {
    check(db.objectStoreNames.length === 1 && db.objectStoreNames[0] === "vault");
    const items = await request(db.transaction("vault", "readonly").objectStore("vault").getAll());
    check(items.length === 1);
    record = items[0];
  } finally {
    db.close();
  }
  const fields = Object.keys(record).sort();
  check(fields.join(" ") === "data iv revision salt");
  const bytes = Object.fromEntries(
    fields.map((name) => {
      const s = record[name];
      check(/^[A-Za-z0-9_-]+$/.test(s));
      return [name, atob(s.replaceAll("-", "+").replaceAll("_", "/")).length];
    }),
  );
  check(
    bytes.iv === 12 &&
      bytes.revision === 16 &&
      bytes.salt === 16 &&
      bytes.data > 4096 &&
      (bytes.data - 16) % 4096 === 0,
  );
  const serialized = JSON.stringify(record);
  for (const value of [
    serialized,
    document.documentElement.outerHTML,
    document.title,
    location.href,
  ]) {
    check(!markers.some((key) => value.includes(key)));
  }
  const assets = {};
  const names = await caches.keys();
  check(names.length <= 1 && names.every((name) => /^channels-[a-f0-9]{64}$/.test(name)));
  for (const name of names) {
    const cache = await caches.open(name);
    for (const item of await cache.keys()) {
      const url = new URL(item.url);
      check(item.method === "GET" && url.origin === location.origin && !url.search && !url.hash);
      const response = await cache.match(item);
      check(response?.status === 200);
      assets[url.pathname] = await digest(await response.arrayBuffer());
    }
  }
  return {
    fields,
    assets,
    caches: names.length,
    change: await digest(new TextEncoder().encode(serialized)),
  };
};
