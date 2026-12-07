# Lookout

Walkthrough video: https://youtu.be/vvJqDC42BoY

A continuous monitoring agent for a treasury desk. It runs inside OpenClaw on a schedule and decides what is due. It discovers the right Telegraph intents itself, buys the answers from independently ranked miners within a budget, and checks every answer. A significant change must be confirmed by a second miner before anyone is told. It notifies the desk only when something material and confirmed has happened, or when two sources disagree on something that must not be guessed.

Telegraph commercial use case #21: Continuous Autonomous Intelligence (OpenClaw & Hermes). Also #51 (stablecoin treasury watch) and #33 (security desk), below.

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
- **Model:** NVIDIA Nemotron 3 Ultra (`nvidia/nemotron-3-ultra-550b-a55b`): runs 1–2 through OpenRouter's free tier, runs 3–4 through NVIDIA's API (build.nvidia.com), with free OpenRouter models as fallbacks.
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

Run 3 (19:12 UTC, now on NVIDIA's own API):
- Garantex Europe: **no match** from 78001 (OpenSanctions EU FSF index) and **no match** from 804211 (Cachet Sanctions).
- Two independent miners agreed, and both were wrong. A second opinion is not enough when both sources share a blind spot.

Run 4 (19:16 UTC):
- Garantex is now a **known-positive control** (`expect: true`).
- Miner 78001 answered no match again. The helper returned CONTROL FAILED, and the agent sent a **high-priority alert** that every sanctions result this run needs manual review, naming the miner and the receipt.
- The run summary called no counterparty clear.

That makes three versions of the screening rule, each driven by a real failure:

1. A positive change needs a second miner.
2. Sanctions screens always need a second miner, and a disagreement means manual review.
3. A known positive runs as a control, and a miss means the whole check is unreliable this run.

The Wintermute "clear" from run 2 predates the control. The agent should not treat it as settled until a run passes the control.

**Network finding:** two of the ranked `SANCTIONS_SCREENING_MATCH_GENERAL` miners (78001, 804211), plus 3828 in run 1, do not flag Garantex Europe, an OFAC SDN entity since 2022-04-05.

### Scheduled runs (the OpenClaw automation, nobody triggering them)

| Run (UTC) | Bought | Result |
|---|---|---|
| 2026-11-30 20:07 | nothing | Nothing was due yet (every item was within its interval); 0 asks |
| 2026-12-01 00:07 | USTB, BUIDL, ETH gas, Garantex control | USTB 40,158,431.38 (−0.59%, under the 2% alert), BUIDL unchanged, gas 0.0795 gwei. **Garantex control failed** (miner 6255), so the agent sent a high-priority "screening unreliable" alert (ntfy 200) |
| 2026-12-01 04:07 | USTB, BUIDL, ETH gas, Garantex control | USTB 40,149,868.06, BUIDL unchanged, gas 0.0534 gwei. **Garantex control failed again** (miner 3828), and the alert was sent again |

Across all runs, four different ranked sanctions miners (3828, 78001, 804211 and 6255; 78001 twice) have cleared Garantex Europe. It is in OFAC's sdn.csv as entry 36025, GARANTEX EUROPE OU (programs RUSSIA-EO14024, CYBER4). Lookout never reported a counterparty as clear while the control failed. Reported on telegraphprotocol/bounties#208.

One rough edge: in the 00:07 run, the agent recorded an unusable gas answer (miner 4756) as an observation with the value "skip", instead of using the helper's `skip` command. It then bought from the next ranked miner correctly.

The full log, with every receipt, is in `evidence-runs.jsonl`.

## Stablecoin treasury watch (use case #51), added 2026-12-03

The watchlist now covers the stablecoins the desk settles in:
- USDC and USDT total supply on Ethereum, alerting on a move of 3% or more;
- the USDC and USDT peg, alerting below 0.995 or above 1.005;
- USDC attested reserves, alerting on a move of 5% or more.

Each item uses a Telegraph intent with live miners: `TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL`, `CRYPTO_PRICE_USD` and `ASSET_RESERVE_ATTESTATION_GENERAL`. Same rules as the rest of the watchlist: no receipt, no observation; a significant change must be confirmed by a second miner before anyone is alerted.

First run, 2026-12-03 ~14:10 UTC, unattended in OpenClaw on NVIDIA Nemotron:

| Item | Bought value | Miner | Independent check |
|---|---|---|---|
| USDC supply, Ethereum | 45,223,303,814 | 6194 (Truvian) | `totalSupply()` read minutes later: 45,223,000,827 (0.0007% apart; USDC is minted and burned continuously) |
| USDT supply, Ethereum | 80,281,676,137 | 6194 | `totalSupply()`: 80,281,676,136.94, an exact match |
| USDC peg | 0.9998 | 6192 | within the band, no alert |
| USDT peg | 0.99849 | 6192 | within the band, no alert |
| USDC attested reserves | 68,160,000,000 | 6121 (TxLens) | the miner gives no unit. Read as US dollars this is about $68.2B; not confirmed against Circle's own attestation |

These were baselines, so nothing could be "significant" yet. Later scheduled runs compare against them. The run's budget was raised to $0.25 and the MCP server's daily cap to $1.00 of test USDC for the larger watchlist.

## Security desk (use case #33), added 2026-12-05

The same desk also depends on outside infrastructure: the issuers' APIs and domains, its counterparties' domains, and the software it runs. Six watchlist items cover that, each through a Telegraph intent, with two controls whose answer is known in advance:

| Item | Intent | Alert when | Independent truth, read 2026-12-05 |
|---|---|---|---|
| TLS certificate of api.circle.com | `SSL_VERIFICATION_CERT` | certificate invalid (`whenFalse`, new rule in `lookout.mjs`) | valid: Node TLS handshake, DigiCert, expires 2027-04-22 |
| **Control:** expired.badssl.com | `SSL_VERIFICATION_CERT` | must come back **false** | invalid: `CERT_HAS_EXPIRED`. The host serves an expired certificate by design |
| DNS A record for superstate.co | `DNS_RECORD_LOOKUP_GENERAL` | record missing, or any change | resolves: Cloudflare DNS over HTTPS returned 104.26.14.189 and 104.26.15.189, among others |
| **Control:** EICAR test file SHA-256 | `THREAT_INTELLIGENCE_INDICATOR` | must come back **true** (malicious) | the industry-standard antivirus test signature |
| Threat reputation of wintermute.com | `THREAT_INTELLIGENCE_INDICATOR` | flagged malicious; always needs a second miner | none expected |
| CVE-2024-6387 (OpenSSH "regreSSHion") | `CVE_LOOKUP_CVSS` | CVSS 7 or above, meaning patch | 8.1 (NVD and Red Hat). Not in CISA's known-exploited list |

Telegraph's coverage is thin here, and that is itself a finding: `THREAT_INTELLIGENCE_INDICATOR` has 16 miners and only 6 ranked (top score 0.30), and `DNS_RECORD_LOOKUP_GENERAL` has 24 miners and none ranked. The controls show whether a miner says "valid" or "clean" by default.

### First live run, 2026-12-07 22:20 UTC

The same OpenClaw agent on Nemotron 3 Ultra ran these six items on their own, unattended, with a $0.12 run budget. It made 8 paid asks for $0.08 in total. Each line is in `evidence-runs.jsonl` with its Telegraph receipt.

| Item | Answer | Miner | Outcome |
|---|---|---|---|
| TLS api.circle.com | valid | NetWire SSL | recorded, no alert |
| **Control:** expired.badssl.com | invalid | NetWire SSL | **control passed** |
| DNS superstate.co | record exists | PREFLIGHT | recorded, no alert |
| **Control:** EICAR SHA-256 | malicious | PREFLIGHT | **control passed** |
| wintermute.com reputation | DataWire: clean · Nightshift: malicious | 4473, 6243 | **disagreement: alerted for manual review, not reported as clear** |
| CVE-2024-6387 | 8.1 | PREFLIGHT 6255, confirmed by Nightshift 6227 | **confirmed above 7: patch alert** |

Both controls passed, so this run's TLS and threat-intelligence miners did not answer "valid" or "clean" by default. The wintermute.com split is the case the second miner exists for. One threat feed flagged a well-known market maker's domain and another cleared it. Lookout did not pick a side. It raised the disagreement and kept the counterparty off the clear list. We have no independent evidence that wintermute.com is malicious, so a false positive from Nightshift is the likelier explanation. That is a call for a person to make, not for the agent. The CVE score matches NVD and Red Hat.

Notifications were logged, not delivered, because this test watchlist has no `ntfyTopic` set.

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
- So far: four runs (one full, three partial or targeted) on 2026-11-30; the 4-hourly automation is live on our server from then on.
- A second miner agreeing is not proof. When two miners disagree on a high-consequence item, the outcome is manual review, not a verdict.

MIT
