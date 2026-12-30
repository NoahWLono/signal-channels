// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from "preact/hooks";
import { Timer } from "lucide-preact";
import { MAX_TIMER, MIN_TIMER } from "../src/wire.ts";

const units = [
  { s: 604800, name: "week" },
  { s: 86400, name: "day" },
  { s: 3600, name: "hour" },
  { s: 60, name: "minute" },
];
const presets = [0, 300, 3600, 28800, 86400, 604800, 2419200];

export function duration(seconds: number) {
  if (!seconds) return "Off";
  const unit = units.find((u) => seconds % u.s === 0) ?? units[3];
  const count = seconds / unit.s;
  return count + " " + unit.name + (count === 1 ? "" : "s");
}

export function TimerSettings({
  seconds,
  save,
  busy,
}: {
  seconds: number;
  save: (value: number) => void;
  busy: boolean;
}) {
  const [preset, choose] = useState(presets.includes(seconds) ? seconds : -1);
  const defaultUnit =
    seconds && !presets.includes(seconds) ? units.find((u) => seconds % u.s === 0)!.s : 86400;
  const [unit, setUnit] = useState(defaultUnit);
  const [amount, setAmount] = useState(preset === -1 ? String(seconds / defaultUnit) : "3");
  const value = preset === -1 ? Number(amount) * unit : preset;
  const valid =
    preset !== -1 || (/^[1-9][0-9]{0,5}$/.test(amount) && value >= MIN_TIMER && value <= MAX_TIMER);
  return (
    <>
      <p>
        Set how long everyone can see new posts. The timer starts when you tap Publish, even if
        you’re offline. Existing posts keep their timers.
      </p>
      <label>
        Disappear after
        <select value={String(preset)} onChange={(e) => choose(Number(e.currentTarget.value))}>
          {presets.map((v) => (
            <option key={v} value={String(v)}>
              {duration(v)}
            </option>
          ))}
          <option value="-1">Custom time</option>
        </select>
      </label>
      {preset === -1 && (
        <div class="timerFields">
          <label>
            Duration
            <input
              type="text"
              maxLength={6}
              inputMode="numeric"
              autoComplete="off"
              value={amount}
              onInput={(e) => setAmount(e.currentTarget.value)}
              aria-invalid={!valid}
            />
          </label>
          <label>
            Unit
            <select value={String(unit)} onChange={(e) => setUnit(Number(e.currentTarget.value))}>
              {units.map((u) => (
                <option key={u.s} value={String(u.s)}>
                  {u.name.charAt(0).toUpperCase() + u.name.slice(1)}s
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <div class="timerNote" aria-live="polite">
        <Timer size={19} />
        <span>
          {!valid
            ? "Choose a whole number from 1 minute to 90 days."
            : !value
              ? "New posts won’t have a timer. This device keeps up to 100 posts."
              : "New posts will disappear after " +
                duration(value) +
                ", even if a follower hasn’t opened them."}
        </span>
      </div>
      <small>
        People can still save or copy posts. Locked devices clear expired posts when unlocked.
      </small>
      <button class="primary wide" disabled={!valid || busy} onClick={() => save(value)}>
        Save timer
      </button>
    </>
  );
}
