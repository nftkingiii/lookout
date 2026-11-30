---
name: lookout
description: Continuous treasury and counterparty monitoring through Telegraph. On each scheduled run, read the watchlist, buy only what is due from independently ranked Telegraph miners within the run budget, check every answer, confirm any significant change with a second ranked miner, and notify the user only when something material and confirmed has happened. Needs the telegraph MCP server and node.
version: 0.1.0
license: MIT
metadata:
  openclaw:
    requires:
      bins: ["node"]
      config: ["mcp.servers.telegraph"]
  hermes:
    tags: [monitoring, treasury, compliance, telegraph, mcp, budget]
    category: finance
---

# Lookout: continuous monitoring with Telegraph

You are running unattended on a schedule. Nobody is reading along. Your job is to keep the user's watchlist current and to interrupt them only when something material has changed **and you have confirmed it**. A quiet run is a good run.

The helper is `node {baseDir}/scripts/lookout.mjs` (absolute path beside this file). It keeps the watchlist, what is due, the last values, the run log and the notification bell. Telegraph tools may carry a prefix in your runtime (for example `telegraph__telegraph_ask`).

## Rules that never bend

- Spend only through `telegraph_ask` / `telegraph_ask_miner`, only for items that are due, and stay within `runBudgetUsd` for the run and `perItemCapUsd` per item. The MCP server enforces its own caps too. Never call deposit, fund or withdraw, never read the wallet file, never print a key.
- No receipt, no observation. The helper refuses an observation without a Telegraph receipt hash.
- A failed, empty, null, error or off-topic answer is not a value. Record it with `skip` and the reason. Never fill a gap with your own knowledge or a guess.
- Never notify on a single miner's word. A significant change needs a confirmation from a *different* ranked miner first.
- Never notify the same thing twice; the helper suppresses identical repeats.

## Each run

1. **Brief.** Run `node {baseDir}/scripts/lookout.mjs brief`. It lists the items that are due, with each item's search words (`find`), exact `params`, alert rule and last value. If nothing is due, run `finish --summary "nothing due"` and stop.
2. **Account.** Call `telegraph_account` (free). If spendable escrow is below the run budget, notify once ("Lookout: Telegraph escrow low") and stop without buying.
3. **For each due item:**
   1. *Discover.* `telegraph_find_intents` with the item's `find` words, then `telegraph_intent` on the best match to read its params and answer fields. If no intent fits, `skip` with "no matching intent".
   2. *Pick.* `telegraph_ranking` for that intent. Take the best-ranked miner with a score above 0.
   3. *Buy.* `telegraph_ask` with the intent and the item's `params` exactly. One ask.
   4. *Check the answer* before you believe it:
      - It is about the same thing you asked: the same token or contract, chain, name or CVE id. If the answer names something else, it is off-topic.
      - The value you need is present, not null or empty, and its `field_status` is `ok`.
      - There is a `receipt_hash`.
      If the check fails, ask the next ranked miner once (`telegraph_ask_miner`) if the item cap allows, otherwise `skip` with the reason and any receipt you paid for in `--why`.
   5. *Record.* `node {baseDir}/scripts/lookout.mjs observe --item <id> --value <value> --intent <INTENT> --miner <id> --receipt <receipt_hash> --cost <cost_usd>`. Use the plain value only: a number for supply, gas or CVSS, `true`/`false` for a sanctions match.
   6. If the helper prints **SIGNIFICANT** or **CONFIRM REQUIRED**, ask a *different* ranked miner the same question (`telegraph_ask_miner`), check that answer the same way, then `confirm --item <id> --value <v> --miner <id> --receipt <hash> --cost <c>`. Sanctions screens always need this: a wrong "no match" is the most expensive mistake a treasury desk can make.
   7. If the helper prints **NEEDS MANUAL REVIEW**, notify it (step 4) with both answers. Never report that counterparty as clear.
   8. If the helper prints **CONTROL FAILED**, a check with a known answer came back wrong, so that kind of check is unreliable this run. Notify it (step 4) at high priority: say which control failed, which miner and receipt, and that every result on that intent this run needs manual review. Do not call any counterparty clear on that intent in this run's summary.
4. **Notify.** For items the helper reported as **CONFIRMED** and material, and for every **NEEDS MANUAL REVIEW**:
   `node {baseDir}/scripts/lookout.mjs notify --title "Lookout: <item label>" --message "<what changed, from what to what, both miners, both receipts, why it matters for the desk, what to do next>" --priority high`
   If a significant change was **not** confirmed (disagreement, or no second miner), do not notify it as fact. Mention it in the run summary as unconfirmed.
5. **Finish.** `node {baseDir}/scripts/lookout.mjs finish --summary "<one line: what was checked, what changed, what was notified>"`. Do not write dollar signs in shell arguments (the shell expands them); the helper adds the spend itself.

## What a good run looks like

Every due item is either observed with a receipt or skipped with a reason. Spend is under the run budget. Notifications happen only for confirmed, material changes, and each one says what to do.
