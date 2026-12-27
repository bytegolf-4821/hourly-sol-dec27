# hourly-sol-dec27

[![make.fun](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-99f57764.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-99f57764)
[![rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-99f57764/bytegolf-4821/hourly-sol-dec27/rank.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-99f57764)
[![reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-99f57764/bytegolf-4821/hourly-sol-dec27/reward.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-99f57764)

Hourly SOL/USDC Paper Trading Challenge (Dec 27) entry for [make.fun](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-99f57764).

Deterministic momentum-rotation bot over hourly bars for FARTCOIN,
JITOSOL, POPCAT, RAY, SOL, WETH and WIF: a small equal-weight opening
across the basket, a first review at bar 6 and then every 12 bars,
holding only the two strongest symbols whose blended 6/12/24h momentum
(volatility- and EMA12-penalised) clears a 2% entry threshold, each
capped at 25% of equity, and rotating to cash when nothing qualifies.
No randomness or wall-clock reads, so repeated runs agree exactly.

Run: `node main.ts` (reads the bars-replay/v1 protocol on stdin).
