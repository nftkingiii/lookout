# Lookout

A continuous monitoring agent for a treasury desk. It runs inside OpenClaw on a schedule and decides what is due. It discovers the right Telegraph intents itself, buys the answers from independently ranked miners within a budget, and checks every answer. A significant change must be confirmed by a second miner before anyone is told. It notifies the desk only when something material and confirmed has happened, or when two sources disagree on something that must not be guessed.

Telegraph commercial use case #21: Continuous Autonomous Intelligence (OpenClaw & Hermes).

## What it watches (`watchlist.example.json`)

A desk holding tokenized US Treasuries on Ethereum, settling in stablecoins and onboarding OTC counterparties:

| Item | Telegraph intent the agent found | Cadence | Alert when |
|---|---|---|---|
| USTB supply on Ethereum | `TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL` | 4 h | ±2% move |
| BUIDL supply on Ethereum | `TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL` | 4 h | ±2% move |
| Ethereum gas (settlement cost) | `GAS_PRICE_GENERAL` | 4 h | above 20 gwei |
| Counterparty sanctions: Wintermute, Garantex Europe | `SANCTIONS_SCREENING_MATCH_GENERAL` | 24 h | any match. **Always** needs a second miner, because a false "clear" is the costly error |
| Infrastructure CVE-2024-3094 | `CVE_LOOKUP_CVSS` | 24 h | CVSS above 8.9 |

Garantex Europe is on the OFAC SDN list (designated April 2022). It is on the watchlist on purpose, as a known positive.

## How it runs

- **OpenClaw** 2026.11.12 gateway as a service, with an automation `7 */4 * * *` (isolated session).
- **Model:** NVIDIA Nemotron (`nvidia/nemotron-3-ultra-550b-a55b`), first through OpenRouter's free tier.
- **Telegraph MCP server** `@telegraphprotocol/telegraph-protocol-mcp@2.3.0`, escrow wallet on Ethereum Sepolia (test USDC). Server caps: $0.05 per ask, $0.50 per day. Deposit, fund and withdraw tools are hidden from the agent.
- **Skills:**
  - `skills/lookout`: the run procedure, plus `scripts/lookout.mjs`, which keeps the watchlist, what is due, the last values, the run log and the ntfy notifications. It refuses observations without a receipt and refuses a confirmation from the same miner.
  - `vouch`: claim verification, for reuse.
- **Notifications:** ntfy.sh topic (set `ntfyTopic` in the watchlist or `LOOKOUT_NTFY_TOPIC`).

## Evidence (2026-11-30, all paid through Telegraph escrow on Sepolia)

Run 1 (18:28–18:33 UTC, unattended, 7 paid asks, $0.07):

| Item | Value | Miner | Receipt |
|---|---|---|---|
| USTB supply | 40,398,713.82665 | 6126 | `0x727602f9…de58` |
| BUIDL supply | 167,057,411.237549 | 6126 | `0x494580db…9da` |
| ETH gas | 0.2315 gwei | 6126 | `0xa25da69e…233c` |
| Wintermute sanctions | no match | 3828 | `0x54257d5a…81d5` |
| Garantex Europe sanctions | **no match (wrong)** | 3828 | `0x58d98e5b…4b23` |
| CVE-2024-3094 | CVSS 10 | 6204, **confirmed** by 3183 (CIRCL) | `0x0c28520c…f48f`, `0xc9ca996d…b98e` |

- **Independent check:** both supplies match `totalSupply()` read directly from the contracts at the same time, exactly.
- **Notification sent** (ntfy 200): the CVE alert, naming both miners and both receipts.
- **What went wrong:** miner 3828 cleared Garantex Europe, which is sanctioned. Version 1 of the skill only double-checked positive changes, so the false negative passed. Sanctions screens now **always** need a second ranked miner. If the two disagree, the agent sends a "needs manual review" alert and never reports the counterparty as clear.

Run 2 (18:37 UTC, partial):
- Wintermute: no match from miner 78001, confirmed no match by 804211.
- The run stopped at OpenRouter's free-model rate limit before reaching Garantex.

The full log is in `evidence-runs.jsonl`.

## Install

1. Telegraph MCP wallet and caps: see Vouch's `docs/openclaw.md`. Register the server with `TELEGRAPH_MAX_ASK_USD`, `TELEGRAPH_DAILY_LIMIT_USD` and `TELEGRAPH_MAX_BUDGET_USDC`, and `--exclude "telegraph_deposit,telegraph_withdraw*,telegraph_fund*"`.
2. Copy `skills/lookout` (and optionally Vouch's `skills/vouch`) into your OpenClaw workspace `skills/` folder. Replace `{baseDir}` in `SKILL.md` with the skill's absolute path.
3. Copy `watchlist.example.json` to `$LOOKOUT_HOME/watchlist.json` (default `~/.lookout`), edit the items, and set `ntfyTopic`.
4. Schedule it:
   ```bash
   openclaw automations create "7 */4 * * *" --name "Lookout" --session isolated --no-deliver --timeout-seconds 900 \
     --message "Scheduled monitoring run. Use the lookout skill and follow its SKILL.md exactly, start to finish, unattended."
   ```

## Limits

- The Telegraph side is testnet: test USDC, and live but unaudited miner answers.
- The watchlist is ours, not a customer's.
- So far: one full unattended run and one partial run. Free-tier model limits capped how often it could run.
- A second miner agreeing is not proof. When two miners disagree on a high-consequence item, the outcome is manual review, not a verdict.

MIT
