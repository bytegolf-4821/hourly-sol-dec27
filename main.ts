// Hourly SOL/USDC paper-trading bot (Dec 27 edition).
//
// The final grades a future 72-bar window of hourly bars for seven
// Solana-ecosystem symbols, net of 10bps fees and 5bps slippage, and a
// prize needs net PnL above an equal-weight buy-and-hold baseline.
// Guardrails: at least 8 trades, max drawdown 25%, and no symbol may
// exceed 25% of equity.
//
// Strategy, in one paragraph: open with a small equal slice of every
// priced symbol so the book participates from the first bar and the
// trade-count guardrail is met immediately, then review the book at
// bar 6 and every 12 bars after that. At each review every symbol is
// scored by blended 6h/12h/24h momentum (shorter horizons weighted
// more, since 72 bars is short), docked for realised volatility and
// for trading below its EMA12. Only the two strongest symbols with a
// clearly positive score are held, each up to the 25% cap; when
// nothing qualifies the target book is empty, because sitting in cash
// beats buy-and-hold exactly in the falling markets where momentum
// turns negative.
//
// Orders are the difference between current positions and targets.
// Sells go out before buys and buys are sized from cash already on
// hand, because sell proceeds cannot fund buys in the same reply.
// Dust-sized differences are skipped so fee drag stays small.
//
// Fully deterministic: no clock reads, no randomness, and every sort
// breaks ties by symbol name, so the two graded executions of each
// batch produce byte-identical orders.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const PARAMS = {
  // Momentum horizons in bars with their blend weights.
  lookbacks: [
    { bars: 6, weight: 0.5 },
    { bars: 12, weight: 0.3 },
    { bars: 24, weight: 0.2 },
  ],
  holdCount: 2, // strongest symbols kept at each review
  reviewEvery: 12, // bars between reviews after the first
  firstReview: 6, // bar index of the first review
  openingGross: 0.05, // fraction of equity spread over the basket at open.
  // The basket is un-signalled: its hard job is the trade-count
  // guardrail (one buy per symbol, unwound or rotated at the first
  // review), and at 5% each slice is still ~70 USDC on 10k capital,
  // far above the 1 USDC minimum notional. Halving it from a tenth
  // halves the fees and variance of the one position the strategy
  // has no view on, while the signalled deployment from the first
  // review on is unchanged.
  trendPeriod: 12, // EMA length for the trend penalty
  trendPenalty: 0.04, // score docked when price is under the EMA
  volPenalty: 0.35, // score docked per unit of scaled volatility
  minScore: 0.01, // a symbol must beat this to be held. The score is
  // already docked for volatility and for trading under its EMA, so
  // 1% of remaining blended momentum is a real signal, and a 2% bar
  // risks sitting in cash through a moderate rise the bot must beat
  // buy-and-hold in; weak signals still stay in cash.
  weightCap: 0.25, // per-symbol cap, as a fraction of equity
  grossCap: 0.95, // total invested fraction aimed for at a review
  slippageBps: 250, // tolerance sent with each order
  dustFraction: 0.0015, // ignore target diffs below this share of equity
};

// Close-price history per symbol, appended batch by batch. Warm-up
// bars are recorded too, so momentum lookbacks reach back before the
// first graded bar whenever the harness supplies them.
const closes = new Map<string, number[]>();
// Seq of the batch that placed the opening basket, or -1 before it.
// Reviews are anchored to this seq rather than to the absolute batch
// seq: hello may carry warmup_bars, which shifts every absolute seq,
// and the first review should still land firstReview bars after the
// open, not whenever the absolute seq next hits a multiple.
let openedSeq = -1;

// Code-point order for symbol tie-breaks. localeCompare depends on
// the runtime's ICU locale data, which is one more thing that could
// differ between the two graded executions; plain < on ASCII tickers
// cannot.
function bySymbol(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function remember(symbol: string, close: number): void {
  const series = closes.get(symbol);
  if (series) series.push(close);
  else closes.set(symbol, [close]);
}

// Weighted blend of horizon returns. Early on, when fewer bars than a
// horizon exist, the available return is scaled up to the full
// horizon so scores stay comparable across reviews.
function momentum(series: number[]): number {
  const last = series[series.length - 1];
  let total = 0;
  let weightUsed = 0;
  for (const { bars, weight } of PARAMS.lookbacks) {
    const back = Math.min(bars, series.length - 1);
    if (back <= 0) continue;
    const base = series[series.length - 1 - back];
    if (base <= 0) continue;
    total += weight * (last / base - 1) * (bars / back);
    weightUsed += weight;
  }
  return weightUsed > 0 ? total / weightUsed : 0;
}

function ema(series: number[], period: number): number {
  const alpha = 2 / (period + 1);
  let value = series[0];
  for (let i = 1; i < series.length; i++) {
    value += alpha * (series[i] - value);
  }
  return value;
}

// Standard deviation of hourly log returns over the last day or so.
function volatility(series: number[]): number {
  const window = series.slice(-25);
  if (window.length < 3) return 0;
  const moves: number[] = [];
  for (let i = 1; i < window.length; i++) {
    if (window[i - 1] > 0) moves.push(Math.log(window[i] / window[i - 1]));
  }
  if (moves.length < 2) return 0;
  const mean = moves.reduce((sum, x) => sum + x, 0) / moves.length;
  const variance =
    moves.reduce((sum, x) => sum + (x - mean) * (x - mean), 0) / moves.length;
  return Math.sqrt(variance);
}

function score(symbol: string): number {
  const series = closes.get(symbol) ?? [];
  if (series.length < 2) return 0;
  let value = momentum(series);
  value -= PARAMS.volPenalty * volatility(series) * Math.sqrt(12);
  if (series[series.length - 1] < ema(series, PARAMS.trendPeriod)) {
    value -= PARAMS.trendPenalty;
  }
  return value;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) remember(bar.symbol, Number(BigInt(bar.c)));
    if (state.warmingUp) return [];

    const equity = Number(state.equity);
    if (!(equity > 0)) return [];
    const priced = state.hello.symbols
      .map((entry) => entry.symbol)
      .filter((symbol) => state.close(symbol) !== null)
      .sort();
    if (priced.length === 0) return [];

    // Target notional per symbol; anything not listed targets zero.
    const targets = new Map<string, number>();
    if (openedSeq < 0) {
      openedSeq = state.seq;
      const slice = Math.min(
        (equity * PARAMS.openingGross) / priced.length,
        equity * PARAMS.weightCap,
      );
      for (const symbol of priced) targets.set(symbol, slice);
    } else {
      const sinceFirst = state.seq - openedSeq - PARAMS.firstReview;
      if (sinceFirst < 0 || sinceFirst % PARAMS.reviewEvery !== 0) return [];
      const ranked = priced
        .map((symbol) => ({ symbol, value: score(symbol) }))
        .sort((a, b) => b.value - a.value || bySymbol(a.symbol, b.symbol));
      const kept = ranked
        .slice(0, PARAMS.holdCount)
        .filter((row) => row.value > PARAMS.minScore);
      if (kept.length > 0) {
        const each =
          equity * Math.min(PARAMS.weightCap, PARAMS.grossCap / kept.length);
        for (const row of kept) targets.set(row.symbol, each);
      }
    }

    const dust = equity * PARAMS.dustFraction;
    const orders: OrderInput[] = [];

    // Trim or exit anything above its target first.
    for (const symbol of [...state.positions.keys()].sort()) {
      const position = state.positions.get(symbol);
      if (!position || position.qty <= 0n) continue;
      const value = Number(state.value(symbol, position.qty));
      const goal = targets.get(symbol) ?? 0;
      if (value <= 0 || value - goal <= dust) continue;
      const fraction = Math.min(1, (value - goal) / value);
      const qty =
        (position.qty * BigInt(Math.floor(fraction * 1_000_000))) / 1_000_000n;
      if (qty > 0n) {
        orders.push({
          side: 'sell',
          symbol,
          qty,
          max_slippage_bps: PARAMS.slippageBps,
        });
      }
    }

    // Then buy up toward targets with the cash actually on hand,
    // respecting the harness weight room and minimum notional.
    const minNotional = Number(BigInt(state.hello.fees.min_notional_quote_units));
    let cashLeft = Number(state.cash);
    for (const symbol of [...targets.keys()].sort()) {
      const goal = targets.get(symbol) ?? 0;
      const held = state.positions.get(symbol);
      const value = held ? Number(state.value(symbol, held.qty)) : 0;
      const spend = Math.min(goal - value, cashLeft, Number(state.weightRoom(symbol)));
      if (spend <= dust || spend < minNotional) continue;
      orders.push({
        side: 'buy',
        symbol,
        notional_quote_units: BigInt(Math.floor(spend)),
        max_slippage_bps: PARAMS.slippageBps,
      });
      cashLeft -= spend;
    }

    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
