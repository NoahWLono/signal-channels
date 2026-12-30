// SPDX-License-Identifier: AGPL-3.0-only
import { backup, DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, chmodSync } from "node:fs";
import { resolve } from "node:path";
import { assertCounters, assertSchema } from "./store.ts";
import { GENESIS, ensure, checkEvent, checkPayload, verify, signed, hash } from "./wire.ts";

// Offline or snapshot only. Do not walk the live, write-heavy WAL for long periods.
export async function check(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
    assertSchema(db);
    ensure(db.prepare("PRAGMA integrity_check(1)").get()!.integrity_check === "ok", "DATABASE");
    ensure(db.prepare("PRAGMA foreign_key_check").get() === undefined, "REFERENCES");
    assertCounters(db);
    const events = db.prepare(
      "SELECT p.n,p.envelope,a.data,a.untilTime FROM post p LEFT JOIN attachment a ON a.channel=p.channel AND a.n=p.n WHERE p.channel=? ORDER BY p.n",
    );
    for (const row of db
      .prepare("SELECT id,pub,tip,members,head,closed,first,anchor FROM channel")
      .iterate()) {
      let prev = String(row.anchor),
        head = Number(row.first),
        ended = head > 0 && head === row.head && !!row.closed;
      ensure(head >= 0 && head <= Number(row.head) && (head > 0 || prev === GENESIS), "CHECKPOINT");
      for (const post of events.iterate(row.id)) {
        const event = JSON.parse(String(post.envelope));
        if (event.expiry) {
          ensure(
            event.expiry.data === null &&
              (post.data === null || post.untilTime === event.expiry.until),
            "ATTACHMENT",
          );
          event.expiry.data = post.data;
        } else ensure(post.data === null, "ATTACHMENT");
        checkEvent(event);
        await checkPayload(event, Date.now());
        ensure(!ended && post.n === head && event.n === head && prev === event.prev, "CHAIN");
        const key = String(row.pub);
        const message = signed({ op: "publish", key, event });
        await verify(key, message, event.sig);
        prev = await hash(message);
        head++;
        ended = event.stop;
      }
      ensure(row.head === head && row.tip === prev && row.closed === Number(ended), "HEAD");
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}
export async function snapshot(source: string, output: string) {
  const folder = resolve(output);
  ensure(!existsSync(folder), "DESTINATION_EXISTS");
  mkdirSync(folder, { mode: 0o700 });
  const target = folder + "/db.sqlite";
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    await backup(db, target);
  } finally {
    db.close();
  }
  chmodSync(target, 0o600);
  await check(target);
}
