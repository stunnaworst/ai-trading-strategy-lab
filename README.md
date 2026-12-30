# AI Trading Strategy Lab (demo)

Practice trading NQ, MNQ, ES and MES on TradingView prices, under 100K challenge rules. A set of
agents ranks setups; you approve each trade; the server sizes it, holds the stop and enforces the
limits. **Demo only: the lab cannot place a real order.**

> **Not financial advice.** Demo results leave out commissions and do not predict real results.

Node.js (22.5+, built-in SQLite) + Express, and plain HTML/CSS/JS modules. No build step.

```bash
npm install
npm start      # http://localhost:4178
npm test       # sizing, fills, rules, kill switch, accounts
```

## Prices: TradingView

TradingView has no market-data API, and its embeddable charts do not allow CME futures. So there are
two separate things on the page:

| What | Source | Used for trades? |
|---|---|---|
| Index chart | TradingView's embedded chart (Nasdaq-100 / S&P 500 CFD) | No, watching only |
| Contract prices | 1-minute NQ, MNQ, ES, MES bars sent by a TradingView alert | Yes |

To connect the feed, sign in as admin and open **Market > Connect TradingView**. It needs a paid
TradingView plan with two-factor sign-in. Without the CME real-time subscription, bars arrive about
10 minutes late and are labelled *Delayed*. If bars stop, new trades are blocked. There are no
generated prices anywhere: no feed means no trades.

The script is `tradingview/lab-feed.pine`. The site inserts the private webhook key when it shows it
to the admin; the copy in this repo has a placeholder.

## Position size

```
risk per contract = (2 x ATR stop + 1 tick slippage) x dollars per point
contracts         = floor(budget / risk per contract)
budget            = 33% of the daily loss limit ($825 on the demo), halved for a weaker setup
```

Dollars per point: NQ 20, MNQ 2, ES 50, MES 5 (`server/services/contracts.js`). TradingView sends its
own point value and tick size with every message. If they differ from the lab's, that contract is
blocked. The approval screen shows the whole sum.

## Limits (server-side)

- A stop-loss and target on every trade, checked on each 1-minute bar. If one bar touches both, the stop counts.
- 8 minis or 80 micros in total, daily loss limit, trailing drawdown, flat by 16:45 ET, 60 seconds between entries.
- Two losing trades end the day (the lab's own rule).
- NQ, MNQ, ES and MES are one market: you cannot be long one and short another.
- No new trades around high-impact news.
- Kill switch: closes everything at the last price and stops new trades. Clearing it lifts only the switch, not a limit that was hit.

The demo follows Tradeify's published Growth 100K challenge rules (checked 29 December 2026):
$6,000 target, $3,500 end-of-day trailing drawdown, $2,500 daily loss, no consistency rule. Check your
own dashboard before a real challenge.

## Admin sign-in

Visitors can look. Running analysis, approving trades, the kill switch, accounts and the TradingView
setup need the admin; the server checks this on every write. Live contract prices are admin-only
because the exchange licenses them to one person.

The first start writes a generated password to `~/.config/ai-trading-lab/admin-password.txt` (outside
the repo, readable only by the server's user). Change it from the page header; that deletes the file.

## Challenge and live accounts

**Accounts > Add a challenge or live account** asks for every rule and fills in nothing. A challenge
account can then drive the demo. A live account is saved but locked. No broker logins are asked for.

## Layout

```
server/services/tradingview.js   webhook intake, bar store, feed status
server/services/contracts.js     point values and position size
server/services/demoTrading.js   approval checks, fills, exits
server/services/accounts.js      demo rules and account form checks
server/services/admin.js         sign-in and write protection
server/risk/                     limits, halts, kill switch
server/agents/                   the analysis steps and their votes
server/store/                    SQLite (server/data/lab.db, git-ignored)
public/js/market.js              chart, price tiles, setup guide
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
