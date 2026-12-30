// SPDX-License-Identifier: AGPL-3.0-only
import { VERIFIED, type StorageCall } from "./access.ts";
import { statSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { createHash, timingSafeEqual } from "node:crypto";
import {
  CAP,
  PAGE,
  MAX_INDEX,
  WINDOW,
  MAX_TIMER,
  GENESIS,
  Failure,
  ensure,
  signed,
  exact,
  index,
  token,
  verify,
  checkEvent,
  checkPayload,
  withoutBody,
  type Command,
  type Answer,
  type Event,
} from "./wire.ts";

export const DAY = 86_400_000;
export const LEASE = 90 * DAY;
const digest = (value: string) => createHash("sha256").update(value).digest();
export const commitment = (s: string) => digest(s).toString("base64url");
const safeEqual = (a: string, b: string) => timingSafeEqual(Buffer.from(a), Buffer.from(b));
const ok = { ok: true } as const;
type ChannelRow = {
  id: number;
  members: number;
  head: number;
  tip: string;
  first: number;
  anchor: string;
  grant: string;
  admin: string;
  closed: number;
};
const schema = `
  CREATE TABLE channel (
    id INTEGER PRIMARY KEY,
    pub TEXT NOT NULL UNIQUE,
    grant TEXT NOT NULL, admin TEXT NOT NULL,
    head INTEGER NOT NULL DEFAULT 0,
    tip TEXT NOT NULL,
    members INTEGER NOT NULL DEFAULT 0 CHECK (members BETWEEN 0 AND 5000000),
    closed INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE follower (
    id INTEGER PRIMARY KEY,
    channel INTEGER NOT NULL REFERENCES channel(id),
    ticket BLOB NOT NULL CHECK(length(ticket)=32),
    expires INTEGER NOT NULL,
    UNIQUE(channel,ticket)
  ) STRICT;
  CREATE INDEX expiry ON follower(expires);
  CREATE TRIGGER admitted AFTER INSERT ON follower BEGIN
    UPDATE channel SET members=members+1 WHERE id=NEW.channel;
  END;
  CREATE TRIGGER released AFTER DELETE ON follower BEGIN
    UPDATE channel SET members=members-1 WHERE id=OLD.channel;
  END;
  CREATE TABLE spent (
    channel INTEGER NOT NULL, ticket BLOB NOT NULL, untilTime INTEGER NOT NULL,
    PRIMARY KEY(channel,ticket)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX spent_expiry ON spent(untilTime);
  CREATE TABLE post (
    channel INTEGER NOT NULL REFERENCES channel(id),
    n INTEGER NOT NULL, envelope TEXT NOT NULL,
    PRIMARY KEY(channel,n)
  ) STRICT, WITHOUT ROWID;
  PRAGMA user_version=1;
`;

const history = `
          ALTER TABLE channel ADD COLUMN first INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE channel ADD COLUMN anchor TEXT NOT NULL DEFAULT '${GENESIS}';
          ALTER TABLE post ADD COLUMN expires INTEGER NOT NULL DEFAULT 0;
          CREATE INDEX post_expiry ON post(expires,channel,n);
          PRAGMA user_version=2;
        `;
const attachments = `
        CREATE TABLE attachment (
          channel INTEGER NOT NULL, n INTEGER NOT NULL, untilTime INTEGER NOT NULL,
          data TEXT NOT NULL CHECK(length(data) BETWEEN 1 AND 7000),
          PRIMARY KEY(channel,n),
          FOREIGN KEY(channel,n) REFERENCES post(channel,n) ON DELETE CASCADE
        ) STRICT, WITHOUT ROWID;
        CREATE INDEX deadline ON attachment(untilTime);
        PRAGMA user_version=3;
      `;

// The admission and release triggers and cap constraint are part of the
// safety boundary. A version number alone does not prove they are present.
// Compare against the actual migrations, including constraints and indexes.
function definitions(db: DatabaseSync) {
  return db
    .prepare("SELECT sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name")
    .all()
    .map(({ sql }) =>
      String(sql)
        .replace(/\s+/g, " ")
        .replace(/\s*([,()])\s*/g, "$1")
        .trim(),
    );
}
let reference: string | undefined;
export function assertSchema(db: DatabaseSync) {
  ensure(db.prepare("PRAGMA user_version").get()!.user_version === 3, "SCHEMA");
  if (reference === undefined) {
    const sample = new DatabaseSync(":memory:");
    try {
      sample.exec(schema + history + attachments);
      reference = JSON.stringify(definitions(sample));
    } finally {
      sample.close();
    }
  }
  ensure(reference === JSON.stringify(definitions(db)), "SCHEMA");
}

export function assertCounters(db: DatabaseSync) {
  const mismatch = db
    .prepare(
      "SELECT 1 FROM channel AS c WHERE members NOT BETWEEN 0 AND ? OR members != (SELECT COUNT(*) FROM follower WHERE channel=c.id) LIMIT 1",
    )
    .get(CAP);
  ensure(!mismatch, "COUNTER");
}

// All checks and writes for an admission share one database write lock. The
// counter is also constrained by SQLite, independently of application logic.
export class Store {
  readonly db: DatabaseSync;
  private statements = new Map<string, StatementSync>();
  sweepSoon = false;
  readonly now: () => number;
  constructor(path: string, now = Date.now, existing: false | "required" | "audit" = false) {
    this.now = now;
    if (existing) {
      const file = statSync(path, { throwIfNoEntry: false });
      ensure(file?.isFile() && file.size > 0, "An existing ledger is required");
    }
    this.db = new DatabaseSync(path);
    try {
      this.db.exec(
        "PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA cache_size=-131072;",
      );
      this.transaction(() => {
        const version = this.sql("PRAGMA user_version").get()!.user_version;
        if (version === 0) {
          ensure(!existing && definitions(this.db).length === 0, "SCHEMA");
          this.db.exec(schema);
        } else ensure(version === 1 || version === 2 || version === 3, "SCHEMA");
        if (version === 1 || version === 0) {
          // Existing envelopes without timestamps receive one window on migration.
          this.db.exec(history);
          this.sql("UPDATE post SET expires=?").run(Math.ceil((this.now() + LEASE) / DAY) * DAY);
        }
        if (version !== 3) this.db.exec(attachments);
        assertSchema(this.db);
        // In provisioned mode the primary checks the roster before forking.
        // Repeating an O(roster) scan on every worker would delay startup.
        if (existing === "audit") assertCounters(this.db);
      });
    } catch (e) {
      this.db.close();
      throw e;
    }
  }
  private sql(query: string) {
    let s = this.statements.get(query);
    if (!s) {
      s = this.db.prepare(query);
      this.statements.set(query, s);
    }
    return s;
  }
  close() {
    this.db.close();
  }
  transaction<T>(f: () => T, write = true): T {
    this.db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      const ret = f();
      ensure(!(ret instanceof Promise));
      this.db.exec("COMMIT");
      return ret;
    } catch (err) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
  }
  private channel(key: string) {
    const row = this.sql("SELECT * FROM channel WHERE pub=?").get(key) as ChannelRow | undefined;
    ensure(row, "AUTH");
    return row;
  }
  // Called only after grant authentication, or by the offline capacity test.
  admit(id: number, ticket: Uint8Array, now: number) {
    ensure(this.db.isTransaction);
    if (this.sql("SELECT 1 FROM follower WHERE channel=? AND ticket=?").get(id, ticket)) return;
    ensure(
      !this.sql("SELECT 1 FROM spent WHERE channel=? AND ticket=? AND untilTime>?").get(
        id,
        ticket,
        now,
      ),
      "REVOKED",
    );
    const available = this.sql("SELECT 1 FROM channel WHERE id=? AND closed=0 AND members<?").get(
      id,
      CAP,
    );
    ensure(available, "FULL");
    this.sql("INSERT INTO follower(channel,ticket,expires) VALUES (?,?,?)").run(
      id,
      ticket,
      Math.floor(now / DAY + 90) * DAY + DAY,
    );
  }
  sweep() {
    return this.transaction(() => {
      const now = this.now();
      const expired = this.sql(
        "DELETE FROM attachment WHERE (channel,n) IN (SELECT channel,n FROM attachment WHERE untilTime<=? ORDER BY untilTime LIMIT 500)",
      ).run(now).changes;
      const due = this.sql(
        "SELECT p.channel,p.n,p.envelope,c.pub FROM post p JOIN channel c ON c.id=p.channel WHERE p.expires<=? ORDER BY p.expires,p.channel,p.n LIMIT 500",
      ).all(now);
      let removed = 0;
      for (const row of due) {
        const event = JSON.parse(String(row.envelope)) as Event;
        const tip = commitment(signed({ op: "publish", key: String(row.pub), event }));
        const moved = this.sql(
          "UPDATE channel SET first=first+1,anchor=? WHERE id=? AND first=?",
        ).run(tip, row.channel, row.n);
        if (moved.changes) {
          this.sql("DELETE FROM post WHERE channel=? AND n=?").run(row.channel, row.n);
          removed++;
        }
      }
      const spent = this.sql(
        "DELETE FROM spent WHERE (channel,ticket) IN (SELECT channel,ticket FROM spent WHERE untilTime<=? LIMIT 2000)",
      ).run(now).changes;
      const released = this.sql(
        "DELETE FROM follower WHERE id IN (SELECT id FROM follower WHERE expires<=? LIMIT 2000)",
      ).run(now).changes;
      this.sweepSoon = expired === 500 || removed === 500 || spent === 2000 || released === 2000;
      return released;
    });
  }
  private publish(q: Extract<Command, { op: "publish" }>, row: ChannelRow) {
    const e = q.event;
    const tip = commitment(signed(q));
    if (row.head === e.n + 1 && safeEqual(row.tip, tip)) return ok;
    ensure(!row.closed, "CLOSED");
    ensure(e.n === row.head && e.prev === row.tip && e.n < MAX_INDEX, "CONFLICT");
    const now = this.now();
    if (e.expiry) ensure(e.expiry.until <= now + MAX_TIMER * 1000 + WINDOW, "CLOCK");
    this.sql("INSERT INTO post VALUES(?,?,?,?)").run(
      row.id,
      e.n,
      JSON.stringify(withoutBody(e)),
      Math.max(Math.ceil((now + LEASE) / DAY) * DAY, e.expiry?.until ?? 0),
    );
    if (e.expiry && e.expiry.until > now) {
      ensure(e.expiry.data !== null, "CLOCK");
      this.sql("INSERT INTO attachment VALUES (?,?,?,?)").run(
        row.id,
        e.n,
        e.expiry.until,
        e.expiry.data,
      );
    }
    this.sql("UPDATE channel SET head=head+1,tip=?,closed=? WHERE id=?").run(
      tip,
      Number(e.stop),
      row.id,
    );
    return ok;
  }
  async dispatch(q: StorageCall): Promise<Answer> {
    ensure(q && typeof q === "object" && typeof q.key === "string" && q.key.length === 87);
    const { key } = q;
    switch (q.op) {
      case "create": {
        exact(q, "op key grant admin sig");
        token(q.grant);
        token(q.admin);
        await verify(key, signed(q), q.sig);
        return this.transaction(() => {
          this.sql(
            "INSERT INTO channel(pub,grant,admin,tip) VALUES(?,?,?,?) ON CONFLICT(pub) DO NOTHING",
          ).run(key, q.grant, q.admin, GENESIS);
          const row = this.channel(key);
          ensure(row.grant === q.grant && row.admin === q.admin, "CONFLICT");
          return ok;
        });
      }
      case "rotate": {
        exact(q, "op key previous grant sig");
        token(q.previous);
        token(q.grant);
        await verify(key, signed(q), q.sig);
        return this.transaction(() => {
          const row = this.channel(key);
          ensure(!row.closed, "CLOSED");
          if (row.grant === q.grant) return ok;
          ensure(row.grant === q.previous, "CONFLICT");
          this.sql("UPDATE channel SET grant=? WHERE id=?").run(q.grant, row.id);
          return ok;
        });
      }
      case "publish": {
        exact(q, "op key event");
        checkEvent(q.event);
        await verify(key, signed(q), q.event.sig);
        await checkPayload(q.event, this.now());
        return this.transaction(() => this.publish(q, this.channel(key)));
      }
      case "stats": {
        exact(q, "op key pass");
        token(q.pass);
        const row = this.channel(key);
        ensure(safeEqual(row.admin, commitment(q.pass)), "AUTH");
        return { count: row.members, head: row.head };
      }
      case "join": {
        exact(q, "op key grant pass at from");
        token(q.grant);
        token(q.pass);
        index(q.from);
        const now = this.now();
        ensure(Number.isSafeInteger(q.at) && Math.abs(now - q.at) < WINDOW, "CLOCK");
        return this.transaction(() => {
          const row = this.channel(key);
          ensure(safeEqual(row.grant, commitment(q.grant)), "INVITE");
          ensure(!row.closed, "CLOSED");
          ensure(q.from <= row.head, "CONFLICT");
          ensure(q.from >= row.first, "EXPIRED");
          this.admit(row.id, digest(q.pass), now);
          return ok;
        });
      }
      case "leave": {
        exact(q, "op key pass");
        token(q.pass);
        return this.transaction(() => {
          const row = this.channel(key);
          const ticket = digest(q.pass);
          const result = this.sql("DELETE FROM follower WHERE channel=? AND ticket=?").run(
            row.id,
            ticket,
          );
          if (result.changes)
            this.sql("INSERT OR REPLACE INTO spent VALUES (?,?,?)").run(
              row.id,
              ticket,
              this.now() + 2 * WINDOW,
            );
          return ok;
        });
      }
      case "issue":
      case "cleared":
      case "read": {
        if (q.op === "cleared") {
          exact(q, "op key from verified");
          ensure(q.verified === VERIFIED, "AUTH");
        } else {
          exact(q, q.op === "issue" ? "op key pass" : "op key pass from");
          token(q.pass);
        }
        if (q.op !== "issue") index(q.from);
        const now = this.now(),
          ticket = q.op === "cleared" ? null : digest(q.pass);
        let renew = false;
        const page = this.transaction(() => {
          const row = this.channel(key);
          if (ticket) {
            const slot = this.sql("SELECT expires FROM follower WHERE channel=? AND ticket=?").get(
              row.id,
              ticket,
            );
            ensure(slot && Number(slot.expires) > now, "REVOKED");
            renew = Number(slot.expires) < now + LEASE - 7 * DAY;
          }
          if (q.op === "issue") return ok;
          ensure(q.from <= row.head, "CONFLICT");
          ensure(q.from >= row.first, "EXPIRED");
          const events =
            row.head === q.from
              ? []
              : this.sql(
                  "SELECT p.envelope,a.data FROM post p LEFT JOIN attachment a ON a.channel=p.channel AND a.n=p.n AND a.untilTime>? WHERE p.channel=? AND p.n>=? ORDER BY p.n LIMIT ?",
                )
                  .all(now, row.id, q.from, PAGE)
                  .map((r) => {
                    const e = JSON.parse(String(r.envelope)) as Event;
                    if (e.expiry && e.expiry.until > now) {
                      ensure(typeof r.data === "string", "UNAVAILABLE");
                      e.expiry.data = r.data;
                    }
                    return e;
                  });
          return { head: row.head, events };
        }, false);
        if (renew && ticket)
          this.sql(
            "UPDATE follower SET expires=? WHERE channel=(SELECT id FROM channel WHERE pub=?) AND ticket=? AND expires>?",
          ).run(Math.ceil((now + LEASE) / DAY) * DAY, key, ticket, now);
        return page;
      }
      default:
        throw new Failure("INVALID");
    }
  }
}
