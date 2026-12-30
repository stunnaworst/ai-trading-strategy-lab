# AI Trading Strategy Lab (demo)

Practice trading NQ, MNQ, ES and MES on real futures prices, under 100K challenge rules. An agent
checks the market every 5 minutes and approves demo trades that pass; the server sizes them, holds the
stop and enforces the limits. **Demo only: the lab cannot place a real order.**

> **Not financial advice.** Demo results include typical fees and do not predict real results.

Node.js (22.5+, built-in SQLite) + Express, and plain HTML/CSS/JS modules. No build step.

```bash
npm install
npm start      # http://localhost:4178
npm test       # sizing, fills, rules, agent, feed, accounts
```

## The agent

`server/services/autopilot.js`. It runs from 6:00 PM ET to the 4:45 PM ET close, Sunday to Friday, and
checks MNQ and MES on finished 5-minute bars. It approves the best setup that has:

- a buy signal (setups only buy),
- at least 3 of 7 checklist items (5 for full size),
- an agent vote of 66% or more,
- a size that fits the budget below.

One trade at a time. It waits 30 minutes after a loss, opens nothing in the last 15 minutes, and skips
news windows, CME holidays, any limit that was hit and any time prices stop. **I approve** on the page
hands approval back to the admin. It keeps running with the page closed, as long as this server is on.

## Prices

| What | Source | Used for trades? |
|---|---|---|
| Contract prices | 1-minute NQ and ES bars from CNBC's public chart feed, once a minute | Yes |
| Index charts | TradingView's embedded charts (Nasdaq-100 / S&P 500 CFD) | No, watching only |
| TradingView alert | Optional webhook, paid plan | Manual approval only |

MNQ is priced from NQ and MES from ES: same index, same tick. The CNBC feed is free and needs no
account, but it is unofficial and could change or stop. If it does, new trades are blocked. There are
no generated prices anywhere.

**TradingView.** The free plan cannot send webhooks, so it cannot feed the lab; use it to watch the
contracts (about 10 minutes late). TradingView's terms also do not allow automated trading decisions on
its data. So if the optional webhook is active, the agent stops approving and the admin decides. The
script is `tradingview/lab-feed.pine`; the site inserts the private key when it shows it to the admin.

## Position size

```
risk per contract = (2 x ATR stop + 1 tick slippage) x dollars per point + round-trip fees
budget            = the smallest of 33% of the daily loss limit, 25% of the drawdown room,
                    and what is left of today's limit
contracts         = floor(budget / risk per contract), half the budget for a weaker setup
```

On the 100K demo that is $825 a trade, so the two losses that end the day cost at most $1,650 of the
$2,500 limit. A gap through a stop can lose more. Dollars per point: NQ 20, MNQ 2, ES 50, MES 5. Fees:
$5.76 a mini, $1.82 a micro (`server/config.js`).

## Limits (server-side)

- A stop-loss and target on every trade, checked on each 1-minute bar. If one bar touches both, the stop counts.
- 8 minis or 80 micros in total, daily loss limit, trailing drawdown, flat by 16:45 ET (12:59 on early-close days), 60 seconds between entries.
- Two losing trades end the day (the lab's own rule).
- NQ, MNQ, ES and MES are one market: you cannot be long one and short another.
- No new trades around high-impact news.
- Kill switch: closes everything at the last price and stops new trades. Clearing it lifts only the switch, not a limit that was hit.

The demo follows Tradeify's published Growth 100K challenge rules (checked 29 December 2026):
$6,000 target, $3,500 end-of-day trailing drawdown, $2,500 daily loss, no consistency rule. Check your
own dashboard before a real challenge.

## Admin sign-in

Visitors can look. Running analysis, choosing who approves trades, the kill switch, accounts and the TradingView
setup need the admin; the server checks this on every write. Live contract prices are admin-only
because the exchange licenses them to one person.

The first start writes a generated password to `~/.config/ai-trading-lab/admin-password.txt` (outside
the repo, readable only by the server's user). Change it from the page header; that deletes the file.

## Challenge and live accounts

**Accounts > Add a challenge or live account** asks for every rule and fills in nothing. A challenge
account can then drive the demo. A live account is saved but locked. No broker logins are asked for.

## Layout

```
server/services/autopilot.js     the approving agent
server/services/freeFeed.js      free futures prices
server/services/marketClock.js   session hours and CME holidays
server/services/tradingview.js   price store, feed status, optional webhook
server/services/contracts.js     point values and position size
server/services/demoTrading.js   approval checks, fills, exits
server/services/accounts.js      demo rules and account form checks
server/services/admin.js         sign-in and write protection
server/risk/                     limits, halts, kill switch
server/agents/                   the analysis steps and their votes
server/store/                    SQLite (server/data/lab.db, git-ignored)
public/js/agent.js               agent status, session track, last check
public/js/sizing.js              position size panel
public/js/market.js              the four futures charts, index charts, TradingView guide
public/js/tradeBoxes.js          draws each demo trade's entry, stop and target on its chart
public/js/trading.js             account strip, trades, approval screen
public/js/accounts.js            rule status and account form
test/lab.test.js                 tests
```

## Deployment

Deployed on the Abacus supercomputer with a systemd unit (Node server on 127.0.0.1:4178) and an
nginx vhost reverse-proxying a native hostname. Deploy files live in `deploy/` and are symlinked
into `/etc`:

```bash
bash deploy/install.sh
# Public URL: https://ai-trading-lab-demo.abacusai.cloud
```

- `deploy/ai-trading-lab.service` — systemd unit (auto-start, restart on failure).
- `deploy/ai-trading-lab-demo.conf` — nginx vhost (SSE buffering off for the live stream,
  iframe-friendly CSP, short edge cache).
- `deploy/install.sh` — idempotent (re)install, safe to re-run after an image update.

---

## License

MIT © Zachary

Charts: TradingView Lightweight Charts 5.4.0, Apache-2.0 (`public/vendor/lightweight-charts.LICENSE.txt`).
