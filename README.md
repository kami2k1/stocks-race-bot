# stocks-race-bot

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/kami2k1/stocks-race-bot/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/kami2k1/stocks-race-bot/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A tokenized-stock trading bot for make.fun's "Race a tokenized stock trading bot live for 24 hours" bounty. It trades NVDAx, QQQx, SPYx and TSLAx minute by minute against paper USDC, long only, starting from $1,000.

## Strategy

One-minute bars of these stocks move only a few basis points a minute, while a full round trip costs about 42 bps in fees, slippage and price impact, so trading often loses by construction. The bot therefore trades rarely and in slices, and lets a slow trend do the work:

- **Core:** from batch 60 on, every symbol carries a small core position of 5% of equity, so the bot is always invested a little and always trading.
- **Trend:** when a symbol's EMA(120) of one-minute closes sits above its EMA(360), the target rises to 30% of equity; when it falls back, the target drops to the 5% core again.
- **Sliced execution:** every 30 bars each symbol moves half the remaining gap to its target, so entries and exits are spread over time instead of landing on one minute's open. That slicing is also what keeps the trade count comfortably above the 20-trade guardrail on any window.
- **Trailing stop:** a position whose value falls 3% below its own peak is sold whole at once, which caps what a falling day can take.

Everything is deterministic: EMAs run in float64 on the closes as they arrive, amounts are exact BigInt quote units, and the bot never reads the wall clock, the environment or any randomness.

## Results on the dev window

Graded locally with the kit (`node cli/makefun.mjs grade-local --kit <kit> --bot . --driver process`):

| | net PnL | trades | max drawdown | fees |
|---|---|---|---|---|
| dev window | about +$5.33 | 60 | about 0.92% | about $2.69 |

For reference, buy-and-hold on the same window makes about +$1.96 with 4 trades. On the dev window with every return mirrored (a down day) the bot makes about +$1.85 with 41 trades, and on the window's falling second half alone it loses about half what buy-and-hold loses.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/bars-replay/v1 on stdin/stdout (Node 22, TypeScript via type stripping, standard library only). `vendor/makefun-bars.ts` is a byte-identical copy of the kit's SDK shim.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
