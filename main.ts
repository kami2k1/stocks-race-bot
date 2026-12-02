// Trend bot for make.fun's "Race a tokenized stock trading bot live for 24 hours"
// (stocks-race-24h-20261202-0400, bars-replay/v1). Long only, paper money.
//
// Idea: one-minute bars of four tokenized stocks move only a few basis points a
// minute, while a full round trip costs about 42 bps in fees, slippage and price
// impact, so trading often loses by construction. This bot therefore trades
// rarely and in slices, and lets a slow trend do the work:
//
//   - Core: from batch 60 on, every symbol carries a small core position of 5%
//     of equity, so the bot is always invested a little and always trading.
//   - Trend: when a symbol's EMA(120) of one-minute closes sits above its
//     EMA(360), the target rises to 30% of equity; when it falls back, the
//     target drops to the 5% core again.
//   - Sliced execution: every 30 bars each symbol moves half the remaining gap
//     to its target, so entries and exits are spread over time instead of
//     landing on one minute's open. That slicing is also what keeps the trade
//     count comfortably above the 20-trade guardrail on any window.
//   - Trailing stop: a position whose value falls 3% below its own peak is
//     sold whole at once, which caps what a falling day can take.
//
// Everything is deterministic: EMAs run in float64 on the closes as they
// arrive, amounts are exact BigInt quote units, and the bot never reads the
// wall clock, the environment or any randomness. The same bars give the same
// orders, run after run.
//
// Local grade on the published dev window (node cli/makefun.mjs grade-local
// --kit <kit> --bot . --driver process): net PnL about +$5.33 on $1,000,
// 60 trades, max drawdown about 0.92%. On the same window with every return
// mirrored (a down day), it makes about +$1.85 with 41 trades, and on the
// window's falling second half alone it loses about half what buy-and-hold
// loses. Fees are about $2.69 on the dev window.

import { BPS, runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

/** First batch that may trade: the core needs an hour of closes behind it. */
const CORE_START = 60;
/** Rebalance step, in batches. */
const STEP_BARS = 30;
/** Core weight per symbol, in bps of equity. */
const CORE_BPS = 500;
/** Trend weight per symbol, in bps of equity. */
const TREND_BPS = 3000;
/** Fast and slow EMA spans, in one-minute bars. */
const FAST_SPAN = 120;
const SLOW_SPAN = 360;
/** Trailing stop: sell whole when a position's value is this far below its peak, in bps. */
const TRAIL_BPS = 300;
/** Smallest move worth an order, in quote units ($5). */
const MIN_MOVE = 5_000_000n;
/** Slippage cap on every order, in bps past the close it was decided on. */
const MAX_SLIPPAGE_BPS = 100;

/** One EMA: the closes it has seen until it starts, then its value. */
interface Ema {
  span: number;
  warm: number[];
  value: number | null;
}

function newEma(span: number): Ema {
  return { span, warm: [], value: null };
}

function stepEma(e: Ema, close: number): void {
  if (e.value !== null) {
    e.value += (2 / (e.span + 1)) * (close - e.value);
    return;
  }
  e.warm.push(close);
  if (e.warm.length === e.span) e.value = e.warm.reduce((a, x) => a + x, 0) / e.span;
}

/** Per-symbol state. */
interface Series {
  fast: Ema;
  slow: Ema;
  /** Peak value of the current position, in quote units. */
  peak: bigint;
}

const series = new Map<string, Series>();

function getSeries(symbol: string): Series {
  let s = series.get(symbol);
  if (s === undefined) {
    s = { fast: newEma(FAST_SPAN), slow: newEma(SLOW_SPAN), peak: 0n };
    series.set(symbol, s);
  }
  return s;
}

/** The target weight of a symbol this batch, in bps of equity. */
function targetBps(state: BarsState, symbol: string, seq: number): bigint {
  if (seq < CORE_START) return 0n;
  const s = getSeries(symbol);
  if (s.fast.value !== null && s.slow.value !== null && s.fast.value > s.slow.value) {
    return BigInt(TREND_BPS);
  }
  return BigInt(CORE_BPS);
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // Feed this batch's closes into the EMAs (a symbol with no bar adds nothing).
    for (const bar of batch.bars) {
      const close = state.close(bar.symbol);
      if (close !== null) {
        const s = getSeries(bar.symbol);
        stepEma(s.fast, Number(close));
        stepEma(s.slow, Number(close));
      }
    }

    const orders: OrderInput[] = [];
    const eq = state.equity;

    // Trailing stops: checked every batch, before any rebalance.
    for (const { symbol } of state.hello.symbols) {
      const held = state.positions.get(symbol);
      if (held === undefined) continue;
      const s = getSeries(symbol);
      const v = state.value(symbol, held.qty);
      if (v > s.peak) s.peak = v;
      if (v * 10000n <= s.peak * BigInt(10000 - TRAIL_BPS)) {
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        s.peak = 0n;
      }
    }

    if (batch.seq < CORE_START || batch.seq % STEP_BARS !== 0) return orders;

    // Sells first: scale down toward target, half the excess value per step.
    // A sell's proceeds land at the next open and never fund a buy of this reply.
    for (const { symbol } of state.hello.symbols) {
      const held = state.positions.get(symbol);
      if (held === undefined) continue;
      const target = (eq * targetBps(state, symbol, batch.seq)) / BPS;
      const heldValue = state.value(symbol, held.qty);
      if (heldValue <= target + MIN_MOVE) continue;
      const excess = heldValue - target;
      // Sell half the excess, in quantity: qty * excess / (2 * heldValue).
      let qty = (held.qty * excess) / (2n * heldValue);
      if (qty > held.qty) qty = held.qty;
      if (qty === 0n) continue;
      if (qty !== held.qty && state.value(symbol, qty) < BigInt(state.hello.fees.min_notional_quote_units)) continue;
      orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }

    // Buys: half the remaining gap to target per step, out of the cash on hand.
    let cash = state.cash;
    for (const { symbol } of state.hello.symbols) {
      const target = (eq * targetBps(state, symbol, batch.seq)) / BPS;
      const held = state.positions.get(symbol);
      const heldValue = held === undefined ? 0n : state.value(symbol, held.qty);
      const gap = target - heldValue;
      if (gap <= MIN_MOVE) continue;
      let amt = gap / 2n;
      const room = (BigInt(state.hello.caps.max_weight_bps) * eq) / BPS - heldValue;
      if (amt > room) amt = room;
      if (amt > cash) amt = cash;
      if (amt < BigInt(state.hello.fees.min_notional_quote_units)) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= amt;
    }

    return orders;
  },
});
