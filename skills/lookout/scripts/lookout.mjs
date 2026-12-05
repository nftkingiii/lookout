#!/usr/bin/env node
// Lookout's memory and alarm bell. Dependency-free. The agent does the thinking and the Telegraph buying;
// this file keeps the watchlist, what is due, what was last seen, the run log, and sends notifications.
//
//   node lookout.mjs brief                         what is due this run, last values, budget
//   node lookout.mjs observe --item ID --value V --intent I --miner M --receipt 0x.. --cost 0.01 [--note ..]
//   node lookout.mjs confirm --item ID --value V --miner M --receipt 0x.. --cost 0.01   second miner for a significant change
//   node lookout.mjs skip --item ID --why "..."    could not establish a value this run (no spend, or failed asks)
//   node lookout.mjs notify --title "..." --message "..." [--priority high]
//   node lookout.mjs finish --summary "..."
//
// State lives in LOOKOUT_HOME (default ~/.lookout): watchlist.json (yours), state.json, runs.jsonl.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const HOME = process.env.LOOKOUT_HOME ?? join(homedir(), ".lookout");
const WATCH = join(HOME, "watchlist.json");
const STATE = join(HOME, "state.json");
const LOG = join(HOME, "runs.jsonl");
mkdirSync(HOME, { recursive: true });

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (k) => {
  const i = args.indexOf(`--${k}`);
  return i > 0 ? args[i + 1] : undefined;
};
const now = () => new Date().toISOString();
const read = (f, d) => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : d);
const watch = read(WATCH, null);
if (!watch) {
  console.error(`No watchlist at ${WATCH}. Copy watchlist.example.json there.`);
  process.exit(2);
}
const state = read(STATE, { items: {}, run: null, notified: [] });
const save = () => writeFileSync(STATE, JSON.stringify(state, null, 2));
const log = (e) => appendFileSync(LOG, JSON.stringify({ ts: now(), run: state.run?.id ?? null, ...e }) + "\n");
const item = (id) => {
  const it = watch.items.find((x) => x.id === id);
  if (!it) {
    console.error(`unknown item ${id}`);
    process.exit(2);
  }
  return it;
};
const RECEIPT = /^0x[0-9a-fA-F]{64}$/;

/** Is the move from old to new significant under the item's rule? */
function significant(it, prev, value) {
  const r = it.alert ?? {};
  const num = Number(value);
  if (r.whenTrue && String(value).toLowerCase() === "true") return `${it.label}: positive (${value})`;
  if (r.whenFalse && String(value).toLowerCase() === "false") return `${it.label}: failed (${value})`;
  if (r.above !== undefined && Number.isFinite(num) && num > r.above) return `${it.label}: ${num} is above ${r.above}`;
  if (r.below !== undefined && Number.isFinite(num) && num < r.below) return `${it.label}: ${num} is below ${r.below}`;
  if (prev === undefined || prev === null) return null;
  const old = Number(prev);
  if (r.changePct !== undefined && Number.isFinite(num) && Number.isFinite(old) && old !== 0) {
    const pct = ((num - old) / Math.abs(old)) * 100;
    if (Math.abs(pct) >= r.changePct) return `${it.label}: ${old} -> ${num} (${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%)`;
  }
  if (r.anyChange && String(prev) !== String(value)) return `${it.label}: ${prev} -> ${value}`;
  return null;
}

switch (cmd) {
  case "brief": {
    if (!state.run || state.run.finished) state.run = { id: now(), started: now(), spent: 0, asks: 0, finished: null };
    const due = watch.items.filter((it) => {
      const last = state.items[it.id]?.checkedAt;
      return !last || Date.now() - Date.parse(last) >= (it.everyHours ?? 4) * 3600_000 - 300_000;
    });
    save();
    console.log(
      JSON.stringify(
        {
          run: state.run.id,
          purpose: watch.purpose,
          runBudgetUsd: watch.runBudgetUsd,
          perItemCapUsd: watch.perItemCapUsd,
          due: due.map((it) => ({ id: it.id, label: it.label, find: it.find, params: it.params, alert: it.alert, last: state.items[it.id] ?? null })),
          notDue: watch.items.filter((it) => !due.includes(it)).map((it) => it.id),
        },
        null,
        1,
      ),
    );
    break;
  }
  case "observe":
  case "confirm": {
    const it = item(opt("item"));
    const value = opt("value");
    const receipt = opt("receipt");
    const cost = Number(opt("cost") ?? 0);
    if (!RECEIPT.test(receipt ?? "")) {
      console.error("REFUSED: an observation needs the Telegraph receipt hash (0x + 64 hex). Use skip if there is none.");
      process.exit(3);
    }
    state.run.spent += cost;
    state.run.asks += 1;
    const prev = state.items[it.id]?.value;
    if (cmd === "observe" && it.expect !== undefined && String(value).toLowerCase() !== String(it.expect).toLowerCase()) {
      // A control item has a known answer. Missing it means this kind of check cannot be trusted this run.
      state.items[it.id] = { value, checkedAt: now(), miner: opt("miner"), intent: opt("intent"), receipt, previous: prev ?? null, pending: null, controlFailed: true };
      state.run.controlFailed = [...(state.run.controlFailed ?? []), it.id];
      log({ kind: "observe", item: it.id, value, expected: it.expect, controlFailed: true, miner: opt("miner"), intent: opt("intent"), receipt, cost });
      save();
      console.log(
        `CONTROL FAILED: ${it.label} is a known ${it.expect} (${it.expectWhy ?? "control"}), miner ${opt("miner")} answered ${value}. ` +
          `Treat every ${opt("intent")} result from this run as unreliable: notify the user that it needs manual review, naming the miner and receipt. Do not report any counterparty as clear on this intent this run.`,
      );
      console.log(`run spend so far $${state.run.spent.toFixed(2)} of $${watch.runBudgetUsd}`);
      break;
    }
    if (cmd === "observe") {
      const why = significant(it, prev, value);
      state.items[it.id] = { value, checkedAt: now(), miner: opt("miner"), intent: opt("intent"), receipt, previous: prev ?? null, pending: why ? { why, value, miner: opt("miner"), receipt } : null };
      // High-consequence items (sanctions) need a second miner whatever the answer: a false "clear" is the costly error.
      const must = !why && it.confirmAlways ? `${it.label}: ${value} (one miner only; this item always needs a second opinion)` : null;
      if (must) state.items[it.id].pending = { why: must, value, miner: opt("miner"), receipt, always: true };
      log({ kind: "observe", item: it.id, value, previous: prev ?? null, miner: opt("miner"), intent: opt("intent"), receipt, cost, note: opt("note"), significant: why, confirmRequired: !!must });
      save();
      console.log(
        why
          ? `SIGNIFICANT: ${why}. Confirm with a different ranked miner before notifying (confirm --item ${it.id} ...).`
          : must
            ? `CONFIRM REQUIRED: ${must}. Ask a different ranked miner and record it with confirm --item ${it.id} ...`
            : `recorded; not significant (previous ${prev ?? "none"})`,
      );
    } else {
      const p = state.items[it.id]?.pending;
      if (!p) {
        console.error("nothing pending for this item");
        process.exit(2);
      }
      if (opt("miner") === p.miner) {
        console.error("REFUSED: confirmation must come from a different miner than the first observation.");
        process.exit(3);
      }
      const agrees = String(value).toLowerCase() === String(p.value).toLowerCase() || (Number.isFinite(Number(value)) && Math.abs(Number(value) - Number(p.value)) <= Math.abs(Number(p.value)) * (watch.confirmTolerancePct ?? 1) / 100);
      state.items[it.id].pending = { ...p, confirmed: agrees, confirmValue: value, confirmMiner: opt("miner"), confirmReceipt: receipt };
      log({ kind: "confirm", item: it.id, value, firstValue: p.value, miner: opt("miner"), receipt, cost, agrees });
      save();
      if (p.always && !agrees) {
        console.log(`DISAGREES on a high-consequence item (${p.miner}: ${p.value}, ${opt("miner")}: ${value}): notify the user that it NEEDS MANUAL REVIEW, naming both miners and receipts. Do not call it clear.`);
      } else if (p.always && agrees && !(p.why && !p.why.includes("one miner only"))) {
        console.log(`CONFIRMED by ${opt("miner")}: both miners agree (${value}). Notify only if the value is material (for sanctions: a match).`);
      } else {
        console.log(agrees ? `CONFIRMED by ${opt("miner")}: notify.` : `DISAGREES (${p.value} vs ${value}): do not notify as fact; report as unconfirmed.`);
      }
    }
    console.log(`run spend so far $${state.run.spent.toFixed(2)} of $${watch.runBudgetUsd}`);
    break;
  }
  case "skip": {
    const it = item(opt("item"));
    state.items[it.id] = { ...(state.items[it.id] ?? {}), checkedAt: now(), lastSkip: opt("why") };
    log({ kind: "skip", item: it.id, why: opt("why"), cost: Number(opt("cost") ?? 0) });
    state.run.spent += Number(opt("cost") ?? 0);
    save();
    console.log("recorded skip");
    break;
  }
  case "notify": {
    const title = opt("title") ?? "Lookout";
    const message = opt("message") ?? "";
    const topic = process.env.LOOKOUT_NTFY_TOPIC ?? watch.ntfyTopic;
    const key = `${title}|${message}`;
    if (state.notified.includes(key)) {
      console.log("already notified with the same text; not sending again");
      break;
    }
    let status = "no topic configured";
    if (topic) {
      const r = await fetch(`https://ntfy.sh/${topic}`, { method: "POST", headers: { Title: title, Priority: opt("priority") ?? "default", Tags: "telescope" }, body: message }).catch((e) => ({ status: String(e) }));
      status = String(r.status);
    }
    state.notified = [...state.notified.slice(-200), key];
    log({ kind: "notify", title, message, status });
    save();
    console.log(`notification ${status === "200" ? "sent" : "NOT sent (" + status + ")"}`);
    break;
  }
  case "finish": {
    state.run.finished = now();
    log({ kind: "finish", summary: opt("summary"), spent: state.run.spent, asks: state.run.asks });
    save();
    console.log(`run closed: ${state.run.asks} paid asks, $${state.run.spent.toFixed(2)}`);
    break;
  }
  default:
    console.error("usage: lookout.mjs brief | observe | confirm | skip | notify | finish (see header)");
    process.exit(2);
}
