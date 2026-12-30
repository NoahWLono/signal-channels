// SPDX-License-Identifier: AGPL-3.0-only
import { render, type ComponentChildren } from "preact";
import { useState, useRef, useEffect, useMemo } from "preact/hooks";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Copy,
  Ellipsis,
  Eye,
  EyeOff,
  KeyRound,
  QrCode,
  LockKeyhole,
  Link2,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
  Trash2,
  UserRoundPlus,
  X,
  Radio,
  Info,
  RotateCw,
  MonitorSmartphone,
  Timer,
} from "lucide-preact";
import init from "../engine/pkg/sender.js";
import { un64, utf, Failure, ensure } from "../src/wire.ts";
import {
  type Channel,
  hasLatest,
  setTimer,
  create,
  follow,
  inspect,
  invite,
  refresh,
  deliver,
  publish,
  rotate,
  count,
  leave,
  fingerprint,
  BODY_LIMIT,
} from "../src/client.ts";
import {
  browserStorage,
  Vault,
  prune,
  shareDevice,
  linkDevice,
  type State,
  type StoragePort,
} from "../src/vault.ts";
import { connect, type Connection } from "../src/transport.ts";
import { Code } from "./qr.tsx";
import { TimerSettings, duration } from "./timer.tsx";
import { Scene } from "./scene.tsx";
declare const __WASM__: string;
declare const __CONNECTION__: Connection | null;
// Keep one current state reference. Holding the original unlock result in
// the parent component would retain removed and expired posts until lock.
type Session = { vault: Vault; current: State };
const messages: Record<string, string> = {
  INVALID: "This data couldn’t be verified. Check that you copied the whole code.",
  CONFLICT: "The channel history doesn’t match this device. Check with the publisher.",
  FULL: "This channel has reached 5,000,000 subscriptions.",
  LOCKED: "Couldn’t unlock. Check your passphrase or device code.",
  SHORT: "Choose at least 12 characters.",
  MATCH: "The passphrases don’t match.",
  AUTH: "This request couldn’t be authenticated. Verify the invitation and service.",
  EXPIRED: "Older posts have expired. Unfollow and ask the publisher for a fresh invitation.",
  INVITE: "This invitation is invalid or has been replaced. Request a new one.",
  CLOCK: "Check your device clock and try again.",
  NETWORK: "Can’t reach the pinned service. Check your connection and retry.",
  STORAGE: "Couldn’t save on this device. Check your available storage.",
  STALE: "Another window changed these channels. Lock and reopen to continue.",
  NAME: "Use 1 to 64 characters without line breaks or direction controls.",
  BODY: "Enter a post up to 4,096 bytes.",
  TIMER: "Set a timer between one minute and 90 days.",
  DEVICE: "Check both parts of your device transfer.",
  CLOSED: "This channel is closed.",
  REVOKED: "This subscription expired or another device left. Remove it here and follow again.",
  LINK_TIME: "This transfer is out of date. Check both device clocks and create a new transfer.",
  CONFIG: "Check the service connection details.",
  DUPLICATE: "This channel is already on this device.",
  PENDING: "Retry the pending action first.",
  UNAVAILABLE: "The service is temporarily unavailable.",
};
function explain(e: unknown) {
  return e instanceof Failure && Object.hasOwn(messages, e.message)
    ? messages[e.message]
    : messages.INVALID;
}
const local = ["localhost", "127.0.0.1"].includes(location.hostname);
function Brand() {
  return (
    <div class="brand">
      <img src="./mark.svg" alt="" />
      Channels
    </div>
  );
}
function Password({
  label,
  value,
  change,
  first = false,
}: {
  label: string;
  value: string;
  change: (s: string) => void;
  first?: boolean;
}) {
  const [visible, set] = useState(false);
  return (
    <label>
      {label}
      <span class="password">
        <input
          {...(visible ? { type: "text" as const } : { type: "password" as const })}
          value={value}
          spellcheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete={first ? "new-password" : "current-password"}
          onInput={(e) => change(e.currentTarget.value)}
          required
          maxLength={512}
        />
        <button
          type="button"
          class="icon"
          aria-label={visible ? "Hide passphrase" : "Show passphrase"}
          onClick={() => set(!visible)}
        >
          {visible ? <EyeOff /> : <Eye />}
        </button>
      </span>
    </label>
  );
}
function Entry({
  port,
  first,
  connection,
  open,
}: {
  port: StoragePort;
  first: boolean;
  connection: Connection | null;
  open: (v: Session) => void;
}) {
  const [phrase, pass] = useState(""),
    [repeat, confirm] = useState(""),
    [config, setConfig] = useState(""),
    [error, warn] = useState(""),
    [busy, set] = useState(false);
  async function submit() {
    if (busy) return;
    set(true);
    warn("");
    try {
      if (first) ensure(phrase === repeat, "MATCH");
      let service = connection;
      if (first && !service) {
        try {
          service = JSON.parse(config);
          ensure(service, "CONFIG");
        } catch {
          throw new Failure("CONFIG");
        }
      }
      const session = first
        ? await Vault.init(port, phrase, service!)
        : await Vault.unlock(port, phrase);
      if (first) void navigator.storage?.persist?.().catch(() => {});
      open({ vault: session.vault, current: session.state });
    } catch (e) {
      warn(explain(e));
      set(false);
    }
  }
  return (
    <main class="entry">
      <section class="onboard">
        <div class="art">
          <Scene />
          <Brand />
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div class="intro">
            <h1>{first ? "Set up Channels" : "Welcome back"}</h1>
            <p>
              {first
                ? "Follow private broadcasts or publish your own. Set a passphrase to protect this device."
                : "Unlock the channels stored on this device."}
            </p>
          </div>
          {first && !connection && (
            <label>
              Service connection
              <textarea
                value={config}
                maxLength={4096}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                onInput={(e) => setConfig(e.currentTarget.value)}
                rows={2}
                placeholder="Paste connection JSON from your operator"
                required
                spellcheck={false}
              />
            </label>
          )}
          <Password
            first={first}
            label={first ? "Create a passphrase" : "Passphrase"}
            value={phrase}
            change={pass}
          />
          {first && (
            <>
              <span class="hint">Use at least 12 characters. Keep a safe copy.</span>
              <Password first label="Confirm passphrase" value={repeat} change={confirm} />
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <button class="primary wide" disabled={busy}>
            {busy ? "Opening…" : first ? "Continue" : "Unlock"}
            <ArrowRight />
          </button>
          <div class="note">
            <LockKeyhole />
            {first
              ? "Only you can unlock this device. Lost passphrases and publishing keys can’t be recovered."
              : "Posts and keys are encrypted on this device."}
          </div>
          {first && local && connection && (
            <small>Local service · relay and gateway on this computer</small>
          )}
        </form>
      </section>
    </main>
  );
}
function Avatar({ c }: { c: Channel }) {
  return (
    <span aria-hidden="true" class={"avatar tint" + (c.key.charCodeAt(9) % 6)}>
      {Array.from(c.name)[0].toUpperCase()}
    </span>
  );
}
function Dialog({
  title,
  children,
  close,
}: {
  title: string;
  children: ComponentChildren;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      aria-label={title}
    >
      <header>
        <h2>{title}</h2>
        <button class="icon" aria-label="Cancel" onClick={close}>
          <X />
        </button>
      </header>
      <div class="modalbody">{children}</div>
    </dialog>
  );
}
function Secret({ value, label, qr = false }: { value: string; label: string; qr?: boolean }) {
  const [showQR, flip] = useState(false);
  const [copied, set] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  return (
    <div class="secret">
      <label>
        {label}
        <textarea
          readOnly
          ref={ref}
          rows={2}
          spellcheck={false}
          autoComplete="off"
          autoCorrect="off"
          value={value}
          onFocus={(e) => e.currentTarget.select()}
        />
      </label>
      <button
        class="secondary wide"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            set(true);
          } catch {
            ref.current?.select();
            set(document.execCommand("copy"));
          }
        }}
      >
        {copied ? <Check /> : <Copy />}
        {copied ? "Copied" : "Copy " + label.toLowerCase()}
      </button>
      {qr && value.length < 2000 && (
        <>
          <button class="wide" aria-expanded={showQR} onClick={() => flip(!showQR)}>
            <QrCode />
            {showQR ? "Hide QR code" : "Show QR code"}
          </button>
          {showQR && <Code value={value} label={label} />}
        </>
      )}
    </div>
  );
}
const titles = {
  add: "Add a channel",
  create: "Create a channel",
  follow: "Follow a channel",
  preview: "Check invitation",
  info: "Channel details",
  timer: "Disappearing messages",
  invite: "Invite followers",
  rotate: "Reset invitations?",
  close: "Close this channel?",
  leave: "Unfollow everywhere?",
  forget: "Remove from this device?",
  transfer: "Link a device",
  link: "Link a subscription",
  security: "Privacy and devices",
  changePassphrase: "Change passphrase",
};
type Panel = keyof typeof titles;
function Action({
  icon,
  children,
  onClick,
  danger = false,
}: {
  icon: ComponentChildren;
  children: ComponentChildren;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button class={"action" + (danger ? " danger" : "")} onClick={onClick}>
      {icon}
      <span>{children}</span>
      <ChevronRight />
    </button>
  );
}
const time = (t: number) =>
  new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const day = (t: number) =>
  new Date(t).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
function waiting(c: Channel) {
  switch (c.pending?.op) {
    case "create":
      return "Waiting to create the channel";
    case "join":
      return "Waiting to follow";
    case "leave":
      return "Waiting to unfollow";
    case "rotate":
      return "Waiting to reset invitations";
    case "publish":
      if (c.pending.event.expiry?.data === null)
        return "This post expired. Retry to sync without sending its text.";
      return c.pending.event.stop ? "Waiting to close the channel" : "Waiting to send your post";
  }
}
function Feed({
  channel: c,
  busy,
  run,
  open,
  back,
  sync,
  send,
  alert,
}: {
  channel: Channel;
  busy: boolean;
  run: (fn: () => Promise<void>) => void;
  open: (p: Panel) => void;
  back: () => void;
  sync: () => Promise<void>;
  send: (s: string) => Promise<void>;
  alert: string;
}) {
  const [body, set] = useState("");
  const feed = useRef<HTMLDivElement>(null);
  const size = utf(body).length;
  useEffect(() => {
    if (c.pending?.op === "publish") set("");
    const el = feed.current!;
    el.scrollTop = el.scrollHeight;
  }, [c.key, c.head]);
  return (
    <section class="thread">
      <header class="topbar">
        <button class="icon mobile" aria-label="Back to channels" onClick={back}>
          <ArrowLeft />
        </button>
        <button class="channelName" onClick={() => open("info")}>
          <Avatar c={c} />
          <span>
            <strong dir="auto">{c.name}</strong>
            <small>
              {c.closed ? "Closed" : c.writer ? "You publish" : "Following · Read only"}
            </small>
          </span>
        </button>
        {c.writer && !c.closed && !c.pending && (
          <button
            class="icon"
            title="Invite followers"
            aria-label="Invite followers"
            onClick={() => open("invite")}
          >
            <UserRoundPlus />
          </button>
        )}
        {!c.writer && !c.closed && (
          <button
            class="icon"
            aria-label="Refresh posts"
            title="Refresh posts"
            disabled={busy}
            onClick={() => run(sync)}
          >
            <RefreshCw class={busy ? "spin" : ""} />
          </button>
        )}
        <button aria-label="Channel details" class="icon" onClick={() => open("info")}>
          <Ellipsis />
        </button>
      </header>
      <div class="posts" ref={feed} role="log" aria-label="Channel posts">
        <button class="secure" onClick={() => open("info")}>
          <LockKeyhole />
          End-to-end encrypted
        </button>
        {Boolean(c.writer?.timer) && !c.closed && !c.pending && (
          <button class="secure timerLink" onClick={() => open("timer")}>
            <Timer />
            New posts disappear after {duration(c.writer!.timer!)}
          </button>
        )}
        {c.posts.length === 0 && (
          <div class="nopost">
            <Radio />
            <h2>
              {c.closed ? "Channel closed" : c.writer ? "Ready to broadcast" : "Waiting for posts"}
            </h2>
            <p>
              {c.closed
                ? "No posts remain on this device."
                : c.head
                  ? "No current posts on this device."
                  : c.writer
                    ? "Publish your first update, then share an invitation."
                    : "Posts from your invitation onward will appear here."}
            </p>
          </div>
        )}
        {c.posts.map((p, i) => (
          <div key={p.n} class="line">
            {(i === 0 || day(c.posts[i - 1].time) !== day(p.time)) && (
              <div class="day">{day(p.time)}</div>
            )}
            <article>
              <div class="posttitle" dir="auto">
                {c.name}
              </div>
              <div class="posttext" dir="auto">
                {p.body}
              </div>
              {p.until && (
                <div class="expiry">
                  <Timer size={14} />
                  <span>
                    Disappears {day(p.until)} at {time(p.until)}
                  </span>
                </div>
              )}
              <footer>
                {p.stop ? "Closing post · " : ""}
                {time(p.time)}{" "}
                {c.writer &&
                  (c.pending?.op === "publish" && p.n === c.head - 1 ? (
                    " · Queued"
                  ) : (
                    <Check size={15} />
                  ))}
              </footer>
            </article>
          </div>
        ))}
      </div>
      {alert && (
        <div class="error" role="alert">
          {alert}
        </div>
      )}
      {c.pending ? (
        <div class="retry">
          <span>{waiting(c)}</span>
          <button class="secondary" disabled={busy} onClick={() => run(sync)}>
            Retry
          </button>
        </div>
      ) : c.writer && !c.closed ? (
        <form
          class="composer"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              await send(body.trim());
              set("");
            });
          }}
        >
          <textarea
            rows={2}
            aria-label="Post"
            spellcheck={false}
            autoCorrect="off"
            autoComplete="off"
            placeholder="Write a post…"
            value={body}
            onInput={(e) => set(e.currentTarget.value)}
            disabled={busy}
          />
          {size > 3400 && (
            <small>
              {size}/{BODY_LIMIT}
            </small>
          )}
          <button
            class="primary circle"
            aria-label="Publish"
            disabled={busy || !body.trim() || size > BODY_LIMIT}
          >
            <Send />
          </button>
        </form>
      ) : (
        <div class="readonly">
          <LockKeyhole />
          {c.closed ? "This channel is closed" : "Only the publisher can post"}
        </div>
      )}
    </section>
  );
}

function Workspace({
  session,
  lock,
  lockProfile,
}: {
  session: Session;
  lock: () => void;
  lockProfile: () => void;
}) {
  const state = session,
    alive = useRef(true),
    running = useRef(false);
  const [channels, update] = useState(state.current.channels),
    [selected, select] = useState(""),
    [query, search] = useState("");
  const [panel, show] = useState<Panel | null>(null),
    [busy, setBusy] = useState(false),
    [error, warn] = useState("");
  const [value, setValue] = useState(""),
    [code, setCode] = useState(""),
    [again, repeat] = useState(""),
    [include, includeLatest] = useState(true);
  const [details, setDetails] = useState({ name: "", fingerprint: "", count: "" }),
    [secret, changeSecret] = useState({ packet: "", code: "" });
  const [unseen, mark] = useState<Set<string>>(new Set());
  const checked = useRef(new Map<string, number>());
  const connection = state.current.connection;
  const rpc = useMemo(() => connect(connection), [connection]);
  useEffect(() => () => rpc.clear(), [rpc]);
  const active = channels.find((c) => c.key === selected);
  const matches = channels.filter((c) => c.name.toLowerCase().includes(query.toLowerCase()));
  function open(p: Panel | null) {
    setValue("");
    setCode("");
    repeat("");
    warn("");
    setDetails({ name: "", fingerprint: "", count: "" });
    changeSecret({ packet: "", code: "" });
    includeLatest(true);
    show(p);
  }
  useEffect(() => {
    let showResults = true;
    const c = active;
    if (c && panel === "info") {
      void fingerprint(c.key).then((f) => {
        if (showResults) setDetails((d) => ({ ...d, fingerprint: f }));
      });
      if (c.writer && !c.pending)
        void count(c, rpc)
          .then((n) => {
            if (showResults) setDetails((d) => ({ ...d, count: n.toLocaleString() }));
          })
          .catch(() => {
            if (showResults) setDetails((d) => ({ ...d, count: "Unavailable" }));
          });
    }
    if (c && panel === "invite") {
      changeSecret({ packet: "", code: "" });
      void invite(c, include)
        .then((packet) => {
          if (showResults) changeSecret({ packet, code: "" });
        })
        .catch((e) => {
          if (showResults) warn(explain(e));
        });
    }
    if (c && panel === "transfer") {
      changeSecret({ packet: "", code: "" });
      void shareDevice(c, connection)
        .then((data) => {
          if (showResults) changeSecret(data);
        })
        .catch((e) => {
          if (showResults) warn(explain(e));
        });
    }
    return () => {
      showResults = false;
    };
  }, [panel, selected, include, active?.latestReceived?.event.n, active?.writer?.latest?.from]);
  function run(action: () => Promise<void>) {
    if (running.current || !alive.current) return;
    running.current = true;
    setBusy(true);
    warn("");
    void action()
      .catch((e) => {
        if (alive.current) warn(explain(e));
      })
      .finally(() => {
        running.current = false;
        setBusy(false);
      });
  }
  async function persist(key: string, c: Channel | null) {
    ensure(alive.current, "LOCKED");
    const arr = state.current.channels.slice();
    const i = arr.findIndex((a) => a.key === key);
    if (c) {
      if (i < 0) arr.unshift(c);
      else arr[i] = c;
    } else if (i >= 0) {
      const removed = arr.splice(i, 1)[0];
      if (removed.pass) rpc.forget(removed.pass);
    }
    const next = prune({ ...state.current, channels: arr });
    await session.vault.save(next);
    state.current = next;
    update(next.channels);
  }
  // Deadline checks never depend on connectivity. If a network operation
  // holds the write queue, hide expired content now and rewrite the vault
  // as soon as the queue is free. Recheck on resume and on clock changes.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      if (!alive.current) return;
      const now = Date.now(),
        next = prune(state.current, now);
      if (next !== state.current) {
        if (running.current) {
          if (
            channels === state.current.channels ||
            prune({ ...next, channels }, now).channels !== channels
          )
            update(next.channels);
          timer = setTimeout(check, 500);
          return;
        }
        running.current = true;
        update(next.channels);
        void session.vault
          .save(next)
          .then(() => {
            state.current = next;
          })
          .catch(() => lock())
          .finally(() => {
            running.current = false;
            if (alive.current) update(next.channels.slice());
          });
        return;
      }
      let deadline = Infinity;
      for (const channel of next.channels)
        for (const post of channel.posts) if (post.until) deadline = Math.min(deadline, post.until);
      if (deadline !== Infinity)
        timer = setTimeout(check, Math.max(1, Math.min(30000, deadline - Date.now())));
    };
    check();
    window.addEventListener("pageshow", check);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pageshow", check);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [channels, busy]);
  async function sync(c: Channel) {
    if (c.pending) {
      const delivered = await deliver(c, rpc);
      await persist(c.key, delivered);
      if (!delivered) {
        select((s) => (s === c.key ? "" : s));
        return;
      }
      c = delivered;
    }
    if (!c.writer && !c.closed) {
      // Limit work per turn on a very old invite. Save every completed page.
      for (let i = 0; i < 8; i++) {
        ensure(alive.current);
        const { next, more } = await refresh(c, rpc);
        if (c.head !== next.head) await persist(c.key, next);
        if (!more) return;
        c = next;
      }
      warn("More posts are available. Refresh to continue.");
    }
  }
  async function queue(c: Channel, add = false) {
    if (add) ensure(!state.current.channels.some((x) => x.key === c.key), "DUPLICATE");
    await persist(c.key, c);
    open(null);
    select(c.key);
    search("");
    await sync(c);
  }
  function choose(c: Channel) {
    if (running.current) return;
    select(c.key);
    mark((previous) => {
      const next = new Set(previous);
      next.delete(c.key);
      return next;
    });
    warn("");
    if (!c.writer && !c.closed && !c.pending) run(() => sync(c));
  }
  // In the list, check one subscription at a time with jitter. Never poll in
  // the background. Fetching cannot block typing or overwrite a newer edit.
  useEffect(() => {
    if (active || panel) return;
    let cancelled = false;
    let fetching = false;
    async function poll() {
      if (cancelled || document.hidden || running.current || fetching || !alive.current) return;
      const now = Date.now();
      const choices = state.current.channels.filter(
        (x) => !x.writer && !x.pending && !x.closed && (checked.current.get(x.key) ?? 0) <= now,
      );
      if (!choices.length) return;
      const row = choices[Math.floor(Math.random() * choices.length)];
      checked.current.set(row.key, now + 120000 + Math.random() * 60000);
      fetching = true;
      try {
        const { next, more } = await refresh(row, rpc);
        if (
          cancelled ||
          running.current ||
          !alive.current ||
          document.hidden ||
          next === row ||
          !state.current.channels.includes(row)
        )
          return;
        if (more) checked.current.delete(row.key);
        run(async () => {
          await persist(row.key, next);
          if (next.closed || next.posts.some((p) => p.n >= row.head))
            mark((previous) => new Set([...previous, row.key]));
        });
      } catch {
        // An explicit refresh displays actionable errors on the affected channel.
      } finally {
        fetching = false;
      }
    }
    const timer = setInterval(() => void poll(), 5500 + Math.random() * 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [selected, panel]);
  // A visible thread gets its own refresh cadence.
  useEffect(() => {
    if (!active || panel || active.writer || active.closed || active.pending) return;
    const refreshVisible = () => {
      const current = state.current.channels.find((x) => x.key === selected);
      if (current && !document.hidden && !current.pending && !current.closed)
        run(() => sync(current));
    };
    const timer = setInterval(refreshVisible, 120000 + Math.random() * 60000);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [selected, panel, active?.pending, active?.closed]);
  useEffect(() => {
    let touched = Date.now(),
      hidden = 0;
    const activity = () => {
      touched = Date.now();
    };
    const check = () => {
      if (Date.now() - touched >= 300000 || (hidden && Date.now() - hidden >= 45000)) lock();
    };
    const visibility = () => {
      check();
      hidden = document.hidden ? Date.now() : 0;
    };
    const timer = setInterval(check, 5000);
    window.addEventListener("pointerdown", activity);
    window.addEventListener("keydown", activity);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", lock);
    return () => {
      alive.current = false;
      clearInterval(timer);
      window.removeEventListener("pointerdown", activity);
      window.removeEventListener("keydown", activity);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", lock);
    };
  }, []);
  const c = active;
  const confirm = (label: string, action: () => Promise<void>, danger = false) => (
    <button
      disabled={busy}
      class={"wide primary" + (danger ? " destructive" : "")}
      onClick={() => run(action)}
    >
      {busy ? "Working…" : label}
    </button>
  );
  const readCode = (label: string) => (
    <label>
      {label}
      <textarea
        rows={4}
        spellcheck={false}
        autoCorrect="off"
        maxLength={40000}
        autoCapitalize="none"
        autoComplete="off"
        value={value}
        onInput={(e) => setValue(e.currentTarget.value)}
        placeholder="Paste here"
        required
      />
    </label>
  );
  const badge = (f: string) => (
    <div class="key">
      <KeyRound />
      Publisher fingerprint<code>{f}</code>
    </div>
  );
  return (
    <main class={"workspace" + (c ? " viewing" : "")}>
      <aside>
        <header>
          <h1>Channels</h1>
          <button title="Lock" aria-label="Lock" class="icon" onClick={lockProfile}>
            <LockKeyhole />
          </button>
          <button aria-label="Add a channel" class="circle primary" onClick={() => open("add")}>
            <Plus />
          </button>
        </header>
        {channels.length > 0 && (
          <label class="search">
            <Search />
            <input
              spellcheck={false}
              autoComplete="off"
              type="search"
              aria-label="Search channels"
              value={query}
              onInput={(e) => search(e.currentTarget.value)}
              placeholder="Search channels"
            />
          </label>
        )}
        <div class="list">
          {matches.map((row) => (
            <button
              key={row.key}
              class={"row" + (row.key === selected ? " chosen" : "")}
              onClick={() => choose(row)}
            >
              <Avatar c={row} />
              <span>
                <strong dir="auto">{row.name}</strong>
                <small dir="auto">
                  {row.pending
                    ? waiting(row)
                    : row.closed
                      ? "Closed"
                      : row.posts.at(-1)?.body || "No posts yet"}
                </small>
              </span>
              {row.writer ? (
                <Radio size={18} />
              ) : unseen.has(row.key) && (row.posts.length > 0 || row.closed) ? (
                <span role="img" aria-label="New posts" class="unread" />
              ) : null}
            </button>
          ))}
          {!channels.length ? (
            <div class="blank">
              <Radio />
              <h3>No channels yet</h3>
              <p>Follow with an invitation or start broadcasting.</p>
              <div class="startMobile">
                <button class="primary" onClick={() => open("follow")}>
                  <Link2 />
                  Follow with invite
                </button>
                <button class="bare" onClick={() => open("create")}>
                  <Plus />
                  Create a channel
                </button>
              </div>
            </div>
          ) : (
            !matches.length && <p class="blank">No matches</p>
          )}
        </div>
        <div class="sidebarfooter">
          <Action onClick={() => open("security")} icon={<ShieldCheck />}>
            Privacy and devices
          </Action>
        </div>
      </aside>
      {c ? (
        <Feed
          channel={c}
          key={c.key}
          busy={busy}
          run={run}
          open={open}
          back={() => {
            select("");
            warn("");
          }}
          sync={() => sync(c)}
          send={async (body) => queue(await publish(c, body))}
          alert={panel ? "" : error}
        />
      ) : (
        <section class="empty">
          <div class="poster">
            <Scene />
          </div>
          <h2>{channels.length ? "Select a channel" : "Your private broadcasts"}</h2>
          <p>
            {channels.length
              ? "Open a channel to read the latest posts."
              : "Only the publisher can post. Followers can’t see each other, and there are no read receipts."}
          </p>
          <button class="primary" onClick={() => open("follow")}>
            <Link2 />
            Follow with invite
          </button>
          <button class="bare" onClick={() => open("create")}>
            <Plus />
            Create a channel
          </button>
        </section>
      )}
      {panel && (
        <Dialog
          key={panel}
          title={titles[panel]}
          close={() => {
            if (!busy) open(null);
          }}
        >
          {panel === "add" && (
            <>
              <Action icon={<Link2 />} onClick={() => open("follow")}>
                Follow with invite
              </Action>
              <Action icon={<Radio />} onClick={() => open("create")}>
                Create a channel
              </Action>
              <Action icon={<Smartphone />} onClick={() => open("link")}>
                Link a subscription
              </Action>
            </>
          )}
          {panel === "security" && (
            <>
              <div class="note">
                <LockKeyhole />
                This device locks after five minutes of inactivity or 45 seconds in the background.
              </div>
              <p>
                Posts use Signal’s Sender Keys. Invitations carry reading keys. Share them only with
                people you trust. Anyone who receives one can forward it.
              </p>
              <p>
                The gateway sees a channel key and a random subscription ID when you renew access.
                Each page uses a fresh proof. Separate relay and gateway operators help hide your IP
                address from the gateway.
              </p>
              <p>
                Channels refresh while you’re viewing a thread or the channel list. The service
                removes inactive subscriptions and old history after about 90 days. This device
                keeps up to 100 posts per channel. Timed posts disappear at the publisher’s
                deadline, or on the next unlock. Anyone can save a copy before then.
              </p>
              <details>
                <summary>Relay · {new URL(connection.relay).host}</summary>
                <p>
                  Use these public settings on your other devices. Confirm the gateway key with the
                  service operator.
                </p>
                <Secret qr label="Service connection" value={JSON.stringify(connection)} />
              </details>
              <Action icon={<MonitorSmartphone />} onClick={() => open("link")}>
                Link a subscription
              </Action>
              <Action icon={<KeyRound />} onClick={() => open("changePassphrase")}>
                Change passphrase
              </Action>
              <Action icon={<LockKeyhole />} onClick={lockProfile}>
                Lock now
              </Action>
            </>
          )}
          {panel === "changePassphrase" && (
            <>
              <p>
                Protect this device with a new passphrase of at least 12 characters. Other devices
                and old backups keep their own passphrases.
              </p>
              <Password label="Current passphrase" value={code} change={setCode} />
              <Password label="New passphrase" first value={value} change={setValue} />
              <Password label="Confirm new passphrase" first value={again} change={repeat} />
              {confirm("Save and lock", async () => {
                ensure(value === again, "MATCH");
                await session.vault.changePassphrase(code, value);
                lockProfile();
              })}
            </>
          )}
          {panel === "create" && (
            <>
              <label>
                Channel name
                <input
                  value={value}
                  spellcheck={false}
                  autoComplete="off"
                  autoCorrect="off"
                  onInput={(e) => setValue(e.currentTarget.value)}
                  maxLength={64}
                  placeholder="Name your channel"
                />
              </label>
              <p>
                Only this device can publish. Losing its storage or passphrase permanently removes
                your ability to post.
              </p>
              <p>
                Up to 5,000,000 subscriptions. Followers see no member list. You’ll see only the
                count.
              </p>
              {confirm("Create channel", async () => queue(await create(value.trim()), true))}
            </>
          )}
          {panel === "follow" && (
            <>
              {readCode("Invitation")}
              <p>Your invitation is checked on this device before connecting.</p>
              {confirm("Check invitation", async () => {
                const i = await inspect(value.trim());
                ensure(!channels.some((a) => a.key === i.key), "DUPLICATE");
                setDetails({ name: i.name, fingerprint: await fingerprint(i.key), count: "" });
                show("preview");
              })}
            </>
          )}
          {panel === "preview" && (
            <>
              <h3 dir="auto">{details.name}</h3>
              <p>
                Compare the full fingerprint with the publisher through a trusted conversation. A
                name alone doesn’t confirm identity.
              </p>
              {badge(details.fingerprint)}
              {confirm("Follow channel", async () => queue(await follow(value.trim()), true))}
            </>
          )}
          {panel === "info" && c && (
            <>
              <div class="identity">
                <Avatar c={c} />
                <h3 dir="auto">{c.name}</h3>
              </div>
              <p>
                {c.writer
                  ? c.pending
                    ? "You publish from this device"
                    : (details.count || "…") +
                      (details.count === "1" ? " subscription" : " subscriptions") +
                      " · Only you can post"
                  : "Read only · No follower list or read receipts"}
              </p>
              {badge(details.fingerprint)}
              {c.writer && !c.pending && !c.closed && (
                <>
                  <Action icon={<UserRoundPlus />} onClick={() => open("invite")}>
                    Invite followers
                  </Action>
                  <Action icon={<Timer />} onClick={() => open("timer")}>
                    Disappearing messages
                    <small>{duration(c.writer.timer ?? 0)}</small>
                  </Action>
                  <Action icon={<RotateCw />} onClick={() => open("rotate")}>
                    Reset invitations
                  </Action>
                  <Action icon={<X />} danger onClick={() => open("close")}>
                    Close channel
                  </Action>
                </>
              )}
              {!c.writer && !c.pending && !c.closed && (
                <p>
                  Only the publisher can set disappearing messages. Timed posts show their
                  expiration even if you read them late.
                </p>
              )}
              {!c.writer && !c.pending && !c.closed && (
                <Action icon={<Smartphone />} onClick={() => open("transfer")}>
                  Link a device
                </Action>
              )}
              {!c.writer && (
                <Action icon={<X />} danger onClick={() => open("leave")}>
                  Unfollow everywhere
                </Action>
              )}
              {(!c.writer || (c.closed && !c.pending)) && (
                <Action danger icon={<Trash2 />} onClick={() => open("forget")}>
                  Remove from this device
                </Action>
              )}
            </>
          )}
          {panel === "timer" && c?.writer && !c.closed && !c.pending && (
            <TimerSettings
              seconds={c.writer.timer ?? 0}
              busy={busy}
              save={(seconds) =>
                run(async () => {
                  await persist(c.key, setTimer(c, seconds));
                  open(null);
                })
              }
            />
          )}
          {panel === "invite" && c && (
            <>
              <p>
                This secret invitation lets anyone who has it follow <b dir="auto">{c.name}</b>.
                Share privately through a trusted Signal conversation.
              </p>
              {hasLatest(c) && (
                <label class="check">
                  <input
                    type="checkbox"
                    checked={include}
                    onChange={(e) => includeLatest(e.currentTarget.checked)}
                  />
                  Include the latest post
                </label>
              )}
              {secret.packet && (
                <Secret qr key={secret.packet} label="Invitation" value={secret.packet} />
              )}
              <small>Clear your clipboard after sharing. Copies can be forwarded.</small>
            </>
          )}
          {panel === "rotate" && c && (
            <>
              <p>
                Old invitations will stop accepting new subscriptions. Existing followers keep
                access. This can’t erase reading keys people already have.
              </p>
              {confirm("Reset invitations", async () => queue(await rotate(c)), true)}
            </>
          )}
          {panel === "close" && c && (
            <>
              <p>
                This permanently stops new posts and subscriptions. People may still have copies of
                earlier posts.
              </p>
              <label>
                Final post
                <textarea
                  spellcheck={false}
                  autoComplete="off"
                  autoCorrect="off"
                  placeholder="Channel closed."
                  value={value}
                  onInput={(e) => setValue(e.currentTarget.value)}
                />
              </label>
              {confirm(
                "Close channel permanently",
                async () => queue(await publish(c, value.trim() || "Channel closed.", true)),
                true,
              )}
            </>
          )}
          {panel === "leave" && c && (
            <>
              <p>
                Your slot will be released. Linked devices may still receive posts for up to 15
                minutes. Copies they already downloaded will remain.
              </p>
              {confirm("Unfollow everywhere", async () => queue(leave(c)), true)}
            </>
          )}
          {panel === "forget" && c && (
            <>
              <p>
                Erase these local posts and keys. This won’t cancel your subscription on another
                device. If this was your last device, the slot will expire after inactivity.
              </p>
              {confirm(
                "Remove locally",
                async () => {
                  await persist(c.key, null);
                  select("");
                  open(null);
                },
                true,
              )}
            </>
          )}
          {panel === "transfer" && (
            <>
              <p>
                On your other device, select Add a channel, then Link a subscription. You’ll share
                one slot and the latest post. Import within 10 minutes. Keep both parts private.
              </p>
              {secret.packet && (
                <>
                  <Secret label="Transfer" value={secret.packet} />
                  <Secret label="Device code" value={secret.code} />
                </>
              )}
              <small>
                Send these separately. Anyone who gets both parts can copy your keys and unfollow
                everywhere, even after the import window.
              </small>
            </>
          )}
          {panel === "link" && (
            <>
              {readCode("Transfer")}
              <label>
                Device code
                <input
                  type="password"
                  autoComplete="off"
                  value={code}
                  onInput={(e) => setCode(e.currentTarget.value)}
                />
              </label>
              <p>Use only a transfer from your own device, on the same service.</p>
              {confirm("Link subscription", async () => {
                const imported = await linkDevice(code.trim(), value.trim(), connection);
                await queue(imported, true);
              })}
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </Dialog>
      )}
    </main>
  );
}
function App({
  port,
  first,
  connection,
}: {
  port: StoragePort;
  first: boolean;
  connection: Connection | null;
}) {
  const [session, open] = useState<Session | null>(null),
    [fresh, reset] = useState(first);
  const locks = useRef<BroadcastChannel | null>(null);
  function lock() {
    open(null);
    reset(false);
  }
  useEffect(() => {
    // Only an instruction to lock, never a secret or identifier. A manual
    // lock and a passphrase change should dismiss other live copies of
    // this profile too. Backgrounding an individual tab stays local.
    try {
      const channel = new BroadcastChannel("channels.1.lock");
      locks.current = channel;
      channel.onmessage = (event) => {
        if (event.data === "lock") lock();
      };
      return () => {
        channel.close();
        locks.current = null;
      };
    } catch {
      // Some storage partitions disable same-origin cross-tab messaging.
    }
  }, []);
  return session ? (
    <Workspace
      session={session}
      lock={lock}
      lockProfile={() => {
        try {
          locks.current?.postMessage("lock");
        } finally {
          lock();
        }
      }}
    />
  ) : (
    <Entry first={fresh} port={port} connection={connection} open={open} />
  );
}
async function start() {
  ensure(window.isSecureContext && crypto.subtle && indexedDB, "STORAGE");
  await init({ module_or_path: un64(__WASM__) });
  const port = await browserStorage();
  const first = !(await port.read());
  let connection: Connection | null = __CONNECTION__;
  if (first && local && !connection) {
    try {
      connection = await (
        await fetch("./config.json", { cache: "no-store", redirect: "error" })
      ).json();
    } catch {}
  }
  render(
    <App port={port} first={first} connection={connection} />,
    document.getElementById("app")!,
  );
  if (
    location.hostname !== "channels.local.invalid" &&
    "serviceWorker" in navigator &&
    (local || location.protocol === "https:") &&
    location.hostname !== "appassets.androidplatform.net"
  )
    void navigator.serviceWorker.register("./sw.js").catch(() => {});
}
start().catch(() =>
  render(
    <main class="boot">
      <Info />
      <h2>Channels couldn’t open</h2>
      <p>
        Use an up-to-date browser with private storage and WebAssembly enabled, over HTTPS or
        localhost.
      </p>
    </main>,
    document.getElementById("app")!,
  ),
);
