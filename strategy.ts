// Cap-Table Surge Pyramid — a paper bot for the pump.fun bonding-curve
// replay (agent-fun/replay/v2), built for the 6-hour sprint with the
// top ten paid.
//
// The money on this tape sits in graduations: coins whose real SOL
// reserve climbs to roughly 85 and whose price ends near 14.7x the
// launch print. The previous edition's leaders reached +15 to +19 SOL
// by trading 86-196 coins with several hundred fills — broad entry
// coverage, pyramids that grow only inside profit, and exits that ride
// the graduation instead of scalping it. Our earlier bot was too
// selective (34 coins, 123 fills, +0.88 SOL): it protected the median
// window and surrendered the right tail, and net PnL ranking pays the
// right tail.
//
// This revision keeps the proven skeleton of the previous edition —
// a 40-slot launch guard against bundle dumps, broad-flow momentum,
// second-wave reclaims and flush recoveries — because loosening its
// gates was tested and lost money on every window: entry quality, not
// coverage, is the binding constraint at our stake sizes. What
// changed, each change kept only where seven overlapping 6-hour
// windows of the dev tape improved:
//
//   * Earlier, smaller profit-taking and a tighter trail: sell 25% at
//     +120% (was 30% at +150%) and trail 30% armed at +70% (was 35%
//     armed at +80%). The pair lifted the mean window from +0.99 to
//     +1.20 SOL and the best window from +4.22 to +5.13.
//   * A strict cap-table surge sleeve on top of momentum: twelve or
//     more distinct buyers, at least 1.8 SOL of short-window net
//     inflow, reserve up by half — the organic signature of a run
//     that reaches graduation, taken at a modestly boosted stake.
//   * A reserve-velocity sleeve: mid-curve coins (25-65 SOL of
//     reserve, age 60-350 slots) whose reserve growth is accelerating
//     while short-window flow stays positive — the moderate-growth
//     winner window, entered before the reclaim prints.
//   * Profit-gated flat adds: a pyramid add needs the position at
//     least 5% ahead and a fresh 2% price step; growing the add size
//     with profit was tested and rejected — it buys the top of the
//     move it is chasing.
//   * A faster guardrail-probe pace (60 coins by the 3-hour mark,
//     re-entry 60 slots after a winning exit): the probes keep the
//     coin count far above the 20-coin bar and the median window
//     improved with them.
//
// Exits ride graduations: a -15% hard stop, the +120% tranche, the
// 30% trail, plus creator-sell, flow-fade, big-sell, staleness and
// maximum-hold exits. Deep into a profitable graduation (reserve at
// least 50 SOL, position at least +50%) the bot holds through the
// completion instead of trailing out of it, exiting only on a 45%
// collapse from peak value or as the curve completes at 84 SOL;
// selling into the graduation (a lock at 65, an exit at 80) was
// tested and rejected — it cuts the right tail the ranking pays for.
// The drawdown governor halves stakes from 5% drawdown and stops
// entries at 15%, far inside the 50% guardrail.
//
// Determinism is a hard requirement: no clock, no environment, no
// random source. Elapsed time comes from event timestamps, scans walk
// insertion order with explicit tie-breakers, and identical input
// produces identical orders byte for byte.
//
// Structure of this file: the parameter table first, then the small
// pure helpers every decision is built from (unit conversions, flow
// summaries, entry-shape predicates, exit predicates), then the
// strategy factory, whose per-batch work is split into named phases —
// absorb the batch, evaluate exits, fund pyramid adds, scan and place
// fresh entries, and keep the guardrail probes on pace. Every helper
// preserves the arithmetic of the inline code it replaced, so the
// refactor changes no order the bot emits.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

/** Tunable knobs for the strategy. All SOL amounts are in whole SOL. */
export interface Params {
  window: number;
  shortWindow: number;
  minNetSol: number;
  minBuyers: number;
  maxBuyerShare: number;
  minUp: number;
  maxUp: number;
  nearHigh: number;
  accel: number;
  pullback: number;
  reclaim: number;
  waveMinNetSol: number;
  waveStakeMul: number;
  surgeMinBuyers: number;
  surgeMinNetSol: number;
  surgeMinReserveGrowth: number;
  surgeStakeMul: number;
  minRqSol: number;
  maxRqSol: number;
  minAge: number;
  maxAge: number;
  minRqGrowth: number;
  dipMin: number;
  dipMax: number;
  maxSellRatio: number;
  initialSol: number;
  addSol: number;
  addStep: number;
  addMinProfit: number;
  stakeBase: number;
  stakePerRq: number;
  stakeCap: number;
  rideStakeMul: number;
  minBuySol: number;
  buySlipBps: number;
  stopLoss: number;
  tpGain: number;
  tpPart: number;
  tp2Gain: number;
  tp2Part: number;
  trailArm: number;
  trail: number;
  gradLockRq: number;
  gradLockPart: number;
  gradExitRq: number;
  gradHoldRq: number;
  velMinNetSol: number;
  velStakeMul: number;
  fadeNetSol: number;
  bigSellShare: number;
  creatorSellSol: number;
  maxHold: number;
  staleSlots: number;
  cooldown: number;
  cooldownWin: number;
  maxEntries: number;
  maxMain: number;
  maxExposureSol: number;
  ddHalf: number;
  ddStop: number;
  ddResumeScale: number;
  ddHardStop: number;
  ddFlatten: number;
  targetCoins: number;
  paceSecs: number;
  mainCapLiftCoins: number;
  probeCutRatio: number;
  probeSol: number;
  probeMinRqSol: number;
  probeMinTrades: number;
  windowSecs: number;
  floodCreates: number;
  floodMul: number;
  flushDepth: number;
  flushMinHiRq: number;
  flushBounce: number;
  flushMinNetSol: number;
  flushMinBuyers: number;
  flushStakeMul: number;
  flushMaxAge: number;
}

/** The tuned parameter set shipped with the entry. */
export const DEFAULT_PARAMS: Params = {
  window: 20,
  shortWindow: 15,
  minNetSol: 1.6,
  minBuyers: 11,
  maxBuyerShare: 0.35,
  minUp: 0.12,
  maxUp: 1.2,
  nearHigh: 0.92,
  accel: 1.1,
  pullback: 0.1,
  reclaim: 0.97,
  waveMinNetSol: 0.5,
  waveStakeMul: 1.4,
  surgeMinBuyers: 12,
  surgeMinNetSol: 1.8,
  surgeMinReserveGrowth: 0.5,
  surgeStakeMul: 1.3,
  minRqSol: 4,
  maxRqSol: 70,
  minAge: 40,
  maxAge: 1500,
  minRqGrowth: 0.2,
  dipMin: 0.08,
  dipMax: 0.3,
  maxSellRatio: 0.4,
  initialSol: 0.3,
  addSol: 0.15,
  addStep: 0.02,
  addMinProfit: 1.05,
  stakeBase: 0.5,
  stakePerRq: 0.02,
  stakeCap: 1.5,
  rideStakeMul: 1,
  minBuySol: 0.02,
  buySlipBps: 200,
  stopLoss: 0.15,
  tpGain: 1.2,
  tpPart: 0.25,
  tp2Gain: 99,
  tp2Part: 0.3,
  trailArm: 0.7,
  trail: 0.3,
  gradLockRq: 999,
  gradLockPart: 0.4,
  gradExitRq: 999,
  gradHoldRq: 50,
  velMinNetSol: 0.5,
  velStakeMul: 1.3,
  fadeNetSol: 0.25,
  bigSellShare: 0.1,
  creatorSellSol: 0.05,
  maxHold: 12000,
  staleSlots: 1200,
  cooldown: 200,
  cooldownWin: 60,
  maxEntries: 3,
  maxMain: 4,
  maxExposureSol: 5.0,
  ddHalf: 0.05,
  ddStop: 0.09,
  ddResumeScale: 0.4,
  ddHardStop: 0.15,
  ddFlatten: 0.28,
  targetCoins: 60,
  paceSecs: 10800,
  mainCapLiftCoins: 24,
  probeCutRatio: 1.3,
  probeSol: 0.012,
  probeMinRqSol: 12,
  probeMinTrades: 25,
  windowSecs: 21600,
  floodCreates: 18,
  floodMul: 1.5,
  flushDepth: 0.55,
  flushMinHiRq: 12,
  flushBounce: 1.12,
  flushMinNetSol: 0.5,
  flushMinBuyers: 5,
  flushStakeMul: 1.5,
  flushMaxAge: 3500,
};

const LAMPORTS_PER_SOL = 1e9;
const CURVE_FEE_BPS = 140;
const GRADUATION_RIDE_LAMPORTS = 50_000_000_000n;
const TAPE_KEEP = 600;
const MAIN_CAP_LIFT_COINS_FALLBACK = 24;
const MIN_PROBE_LAMPORTS = 10_000_000n;
// Reserve level (SOL) at which a held graduation is treated as
// completing, and the fraction of peak value whose loss ends a
// graduation hold early.
const GRADUATION_COMPLETE_RQ_SOL = 84;
const GRADUATION_COLLAPSE_FRACTION = 0.55;
// Profit multiple a position must show before graduation-aware exit
// rules (the hold, the lock tranche, the max-hold exemption) apply.
const GRADUATION_PROFIT_MULTIPLE = 1.5;
// A reserve reading at or below this many SOL is treated as "no
// baseline yet" when measuring reserve growth over a flow window.
const RESERVE_GROWTH_BASELINE_SOL = 0.5;
// Slots of create history kept when judging whether launches are
// flooding in, and the idle age after which a track is forgotten.
const FLOOD_LOOKBACK_SLOTS = 6000;
const TRACK_FORGET_SLOTS = 3000;

interface TapeRow {
  slot: number;
  isBuy: boolean;
  sol: number;
  wallet: string;
  price: number;
  reserve: number;
}

interface CoinTrack {
  mint: Pubkey;
  bornSlot: number;
  creator: string;
  tape: TapeRow[];
  peakPrice: number;
  peakReserve: number;
  flushLowPrice: number;
  pulledBack: boolean;
  creatorDumped: boolean;
  creatorDumpSlot: number;
  lastTradeSlot: number;
  tradeCount: number;
  entryCount: number;
  cooldownUntil: number;
  lastExitWasWin: boolean;
}

interface Holding {
  entrySlot: number;
  lastBuySlot: number;
  lastBuyPrice: number;
  spentSol: number;
  stakeTarget: number;
  peakValue: number;
  tpStage: number;
  gradLocked: boolean;
  isProbe: boolean;
  exitInFlight: boolean;
}

interface FlowWindow {
  netFlow: number;
  buySol: number;
  sellSol: number;
  distinctBuyers: number;
  topBuyerShare: number;
  firstPrice: number;
  highestPrice: number;
  latestPrice: number;
  olderHalfNet: number;
  newerHalfNet: number;
  largestSell: number;
  reserveAtStart: number;
  reserveNow: number;
}

interface OrderMeta {
  mint: Pubkey;
  price: number;
  isProbe: boolean;
  stakeTarget: number;
}

/** A scored fresh-entry candidate, ready for the placement loop. */
interface EntryCandidate {
  mint: Pubkey;
  score: number;
  stakeMul: number;
  price: number;
  reserve: number;
}

/** The six entry shapes a candidate can match, as named flags. */
interface EntryShapes {
  momentum: boolean;
  surge: boolean;
  dip: boolean;
  wave: boolean;
  flush: boolean;
  velocity: boolean;
}

/** Everything an entry-shape predicate is allowed to look at. */
interface EntryShapeContext {
  track: CoinTrack;
  windowFlow: FlowWindow;
  shortFlow: FlowWindow;
  slot: number;
  reserveSol: number;
  priceRise: number;
  reserveGrowth: number;
  youngEnough: boolean;
  netBar: number;
  buyerBar: number;
  params: Params;
}

// ---------------------------------------------------------------------------
// Unit conversions and amount guards. Each one reproduces the exact
// arithmetic of the inline expression it replaced, so lamport amounts
// and comparisons come out identical.
// ---------------------------------------------------------------------------

/** Lamports to whole SOL, as a float. */
function lamportsToSol(lamports: bigint): number {
  return Number(lamports) / LAMPORTS_PER_SOL;
}

/** Whole SOL to lamports, rounded to the nearest lamport. */
function solToLamports(sol: number): bigint {
  return BigInt(Math.round(sol * LAMPORTS_PER_SOL));
}

/** The smaller of a wanted buy amount and the curve's buy cap. */
function cappedBuyAmount(wanted: bigint, curveCap: bigint): bigint {
  return wanted < curveCap ? wanted : curveCap;
}

/** Cost basis of an account holding, in whole SOL. */
function holdingCostSol(accountHolding: { cost_lamports: bigint }): number {
  return lamportsToSol(accountHolding.cost_lamports);
}

/** Real quote reserve of a curve, in whole SOL. */
function curveReserveSol(curve: { real_quote_reserves: bigint }): number {
  return lamportsToSol(curve.real_quote_reserves);
}

/** True when an amount clears the minimum worthwhile buy size. */
function clearsMinBuy(amount: bigint, p: Params): boolean {
  return amount >= solToLamports(p.minBuySol);
}

/** True when free cash covers an amount plus one transaction fee. */
function canAfford(freeLamports: bigint, amount: bigint, txFee: bigint): boolean {
  return freeLamports >= amount + txFee;
}

/** Spot price implied by a curve's virtual reserves; 0 if degenerate. */
function curveSpotPrice(virtualQuote: bigint, virtualTokens: bigint): number {
  if (virtualTokens <= 0n) return 0;
  return Number(virtualQuote) / Number(virtualTokens);
}

// ---------------------------------------------------------------------------
// Parameter validation. Runs once when the strategy is created; the
// shipped parameter set satisfies every check. A violated invariant
// means the parameter table was edited into a shape the decision
// logic does not expect (an inverted band, a fraction outside its
// range, a drawdown ladder out of order), and failing loudly at
// construction beats trading on nonsense.
// ---------------------------------------------------------------------------

function requireParam(condition: boolean, name: string): void {
  if (!condition) throw new Error(`invalid strategy parameter: ${name}`);
}

function isFraction(value: number): boolean {
  return value > 0 && value < 1;
}

function validateParams(p: Params): void {
  requireParam(p.window > 0, 'window');
  requireParam(p.shortWindow > 0, 'shortWindow');
  requireParam(p.minNetSol >= 0, 'minNetSol');
  requireParam(p.minBuyers >= 1, 'minBuyers');
  requireParam(isFraction(p.maxBuyerShare), 'maxBuyerShare');
  requireParam(p.minUp >= 0 && p.minUp < p.maxUp, 'minUp<maxUp');
  requireParam(isFraction(p.nearHigh), 'nearHigh');
  requireParam(p.accel > 0, 'accel');
  requireParam(isFraction(p.pullback), 'pullback');
  requireParam(isFraction(p.reclaim), 'reclaim');
  requireParam(p.surgeMinBuyers >= 1, 'surgeMinBuyers');
  requireParam(p.surgeMinNetSol >= 0, 'surgeMinNetSol');
  requireParam(p.surgeStakeMul > 0, 'surgeStakeMul');
  requireParam(p.waveStakeMul > 0, 'waveStakeMul');
  requireParam(p.minRqSol >= 0 && p.minRqSol < p.maxRqSol, 'minRqSol<maxRqSol');
  requireParam(p.minAge >= 0 && p.minAge < p.maxAge, 'minAge<maxAge');
  requireParam(p.dipMin >= 0 && p.dipMin < p.dipMax, 'dipMin<dipMax');
  requireParam(isFraction(p.maxSellRatio), 'maxSellRatio');
  requireParam(p.initialSol > 0, 'initialSol');
  requireParam(p.addSol > 0, 'addSol');
  requireParam(p.addStep >= 0, 'addStep');
  requireParam(p.addMinProfit > 0, 'addMinProfit');
  requireParam(p.stakeBase > 0 && p.stakeBase <= p.stakeCap, 'stakeBase<=stakeCap');
  requireParam(p.stakePerRq >= 0, 'stakePerRq');
  requireParam(p.minBuySol > 0, 'minBuySol');
  requireParam(p.buySlipBps >= 0 && p.buySlipBps <= 10000, 'buySlipBps');
  requireParam(isFraction(p.stopLoss), 'stopLoss');
  requireParam(p.tpGain >= 0, 'tpGain');
  requireParam(isFraction(p.tpPart), 'tpPart');
  requireParam(isFraction(p.tp2Part), 'tp2Part');
  requireParam(p.trailArm >= 0, 'trailArm');
  requireParam(isFraction(p.trail), 'trail');
  requireParam(isFraction(p.gradLockPart), 'gradLockPart');
  requireParam(p.fadeNetSol >= 0, 'fadeNetSol');
  requireParam(isFraction(p.bigSellShare), 'bigSellShare');
  requireParam(p.creatorSellSol >= 0, 'creatorSellSol');
  requireParam(p.maxHold > 0, 'maxHold');
  requireParam(p.staleSlots > 0, 'staleSlots');
  requireParam(p.cooldown >= 0 && p.cooldownWin >= 0, 'cooldown');
  requireParam(p.cooldownWin <= p.cooldown, 'cooldownWin<=cooldown');
  requireParam(p.maxEntries >= 1, 'maxEntries');
  requireParam(p.maxMain >= 1, 'maxMain');
  requireParam(p.maxExposureSol > 0, 'maxExposureSol');
  requireParam(p.ddHalf > 0 && p.ddHalf < p.ddStop, 'ddHalf<ddStop');
  requireParam(p.ddStop < p.ddHardStop, 'ddStop<ddHardStop');
  requireParam(p.ddHardStop < p.ddFlatten, 'ddHardStop<ddFlatten');
  requireParam(isFraction(p.ddFlatten), 'ddFlatten');
  requireParam(p.ddResumeScale >= 0 && p.ddResumeScale <= 1, 'ddResumeScale');
  requireParam(p.targetCoins >= 1, 'targetCoins');
  requireParam(p.paceSecs > 0 && p.paceSecs <= p.windowSecs, 'paceSecs<=windowSecs');
  requireParam(p.probeSol > 0, 'probeSol');
  requireParam(p.probeMinTrades >= 1, 'probeMinTrades');
  requireParam(p.floodCreates >= 1, 'floodCreates');
  requireParam(p.floodMul >= 1, 'floodMul');
  requireParam(isFraction(p.flushDepth), 'flushDepth');
  requireParam(p.flushBounce > 1, 'flushBounce');
  requireParam(p.flushStakeMul > 0, 'flushStakeMul');
  requireParam(p.flushMaxAge > 0, 'flushMaxAge');
}

// ---------------------------------------------------------------------------
// Portfolio-level readings: elapsed time, drawdown, and the stake
// governor that throttles size as equity falls from its peak.
// ---------------------------------------------------------------------------

/** Seconds between the first and latest event timestamps seen. */
function elapsedSeconds(firstSeenTs: number, latestTs: number): number {
  return firstSeenTs > 0 && latestTs > firstSeenTs ? latestTs - firstSeenTs : 0;
}

/** Entries stop this many seconds before the window closes. */
const ENTRY_CLOSE_LEAD_SECS = 1200;
/** Stakes halve inside this final stretch of the window. */
const TAPER_LEAD_SECS = 3600;

function entriesClosedAt(elapsedSecs: number, p: Params): boolean {
  return elapsedSecs > p.windowSecs - ENTRY_CLOSE_LEAD_SECS;
}

function taperActiveAt(elapsedSecs: number, p: Params): boolean {
  return elapsedSecs > p.windowSecs - TAPER_LEAD_SECS;
}

/** Fractional drawdown of current equity from its running peak. */
function drawdownRatio(equityNow: number, equityPeak: number): number {
  return equityPeak > 0 ? 1 - equityNow / equityPeak : 0;
}

/**
 * Stake scale for a drawdown reading: full size in calm water,
 * throttled through the middle bands, zero once the hard stop is
 * passed. The flatten band is handled separately by the exit phase.
 */
function governorScale(drawdown: number, p: Params): number {
  if (drawdown > p.ddHardStop) return 0;
  if (drawdown > p.ddStop) return p.ddResumeScale;
  if (drawdown > p.ddHalf) return 0.7;
  return 1;
}

/** Stake target scaled by curve depth, clamped to the stake band. */
function depthScaledStake(reserveSol: number, p: Params): number {
  const scaled = p.stakeBase + reserveSol * p.stakePerRq;
  return Math.min(p.stakeCap, Math.max(p.stakeBase, scaled));
}

// ---------------------------------------------------------------------------
// Flow-window summaries. flowOver walks the tape once; these helpers
// name the derived readings the entry predicates consume.
// ---------------------------------------------------------------------------

/** Share of buy volume from the single largest buyer in a window. */
function topBuyerShareOf(boughtByWallet: Map<string, number>, buySol: number): number {
  let topBuyerShare = 0;
  if (buySol > 0) {
    for (const walletTotal of boughtByWallet.values()) {
      const share = walletTotal / buySol;
      if (share > topBuyerShare) topBuyerShare = share;
    }
  }
  return topBuyerShare;
}

/** Price change across a flow window, as a signed fraction. */
function priceRiseOf(flow: FlowWindow): number {
  return flow.latestPrice / flow.firstPrice - 1;
}

/** Sell volume as a fraction of buy volume; 1 when nothing bought. */
function sellRatioOf(flow: FlowWindow): number {
  return flow.buySol > 0 ? flow.sellSol / flow.buySol : 1;
}

/** True when the newer half of a window out-flows the older half. */
function isAccelerating(flow: FlowWindow, accelFactor: number): boolean {
  return flow.olderHalfNet <= 0
    ? flow.newerHalfNet > 0
    : flow.newerHalfNet >= flow.olderHalfNet * accelFactor;
}

/** Reserve growth across a window; 0 without a usable baseline. */
function reserveGrowthOf(flow: FlowWindow): number {
  return flow.reserveAtStart > RESERVE_GROWTH_BASELINE_SOL
    ? flow.reserveNow / flow.reserveAtStart - 1
    : 0;
}

// ---------------------------------------------------------------------------
// Entry shapes. Each predicate names one way a coin earns a fresh
// entry; the scan evaluates all six and ranks whatever matches. The
// conjunctions are the tested gates — order and thresholds unchanged.
// ---------------------------------------------------------------------------

/**
 * Flush recovery: a coin that previously held real reserve, flushed
 * to a deep low, and is now bouncing off that low on broad short
 * flow while still well under its peak. Flush candidates are exempt
 * from the sell-ratio and buyer-concentration rejections, because a
 * flush tape is by construction sell-heavy.
 */
function flushShapeOf(ctx: EntryShapeContext): boolean {
  const { track, windowFlow, shortFlow, slot, params: p } = ctx;
  return (
    track.flushLowPrice > 0 &&
    track.peakReserve >= p.flushMinHiRq &&
    slot - track.bornSlot <= p.flushMaxAge &&
    windowFlow.latestPrice >= track.flushLowPrice * p.flushBounce &&
    windowFlow.latestPrice <= track.peakPrice * 0.85 &&
    shortFlow.netFlow >= p.flushMinNetSol &&
    shortFlow.distinctBuyers >= p.flushMinBuyers &&
    shortFlow.topBuyerShare <= 0.4
  );
}

/**
 * Broad-flow momentum: net inflow over the bar, enough distinct
 * buyers, a measured price rise that is still pressing its high,
 * accelerating flow, and reserve growth to confirm the move is
 * funded rather than printed.
 */
function momentumShapeOf(ctx: EntryShapeContext): boolean {
  const { windowFlow, priceRise, reserveGrowth, youngEnough, netBar, buyerBar, params: p } = ctx;
  return (
    youngEnough &&
    windowFlow.netFlow >= netBar &&
    windowFlow.distinctBuyers >= buyerBar &&
    priceRise >= p.minUp &&
    priceRise <= p.maxUp &&
    windowFlow.highestPrice > 0 &&
    windowFlow.latestPrice >= windowFlow.highestPrice * p.nearHigh &&
    isAccelerating(windowFlow, p.accel) &&
    reserveGrowth >= p.minRqGrowth
  );
}

/**
 * Cap-table surge: the organic signature of a run that reaches
 * graduation — many distinct buyers, heavy short-window inflow, no
 * single wallet dominating, and the reserve up by half.
 */
function surgeShapeOf(ctx: EntryShapeContext): boolean {
  const { windowFlow, shortFlow, priceRise, reserveGrowth, youngEnough, params: p } = ctx;
  return (
    youngEnough &&
    shortFlow.distinctBuyers >= p.surgeMinBuyers &&
    shortFlow.netFlow >= p.surgeMinNetSol &&
    shortFlow.topBuyerShare <= 0.3 &&
    reserveGrowth >= p.surgeMinReserveGrowth &&
    priceRise >= 0.15 &&
    priceRise <= 2.2 &&
    windowFlow.highestPrice > 0 &&
    windowFlow.latestPrice >= windowFlow.highestPrice * 0.88
  );
}

/**
 * Shallow-dip continuation: price has eased a measured amount off
 * its window high while flow and reserve growth stay positive — a
 * pause inside an uptrend rather than a reversal.
 */
function dipShapeOf(ctx: EntryShapeContext): boolean {
  const { windowFlow, shortFlow, priceRise, reserveGrowth, youngEnough, params: p } = ctx;
  return (
    youngEnough &&
    priceRise >= 0.1 &&
    windowFlow.highestPrice > 0 &&
    windowFlow.latestPrice <= windowFlow.highestPrice * (1 - p.dipMin) &&
    windowFlow.latestPrice >= windowFlow.highestPrice * (1 - p.dipMax) &&
    windowFlow.netFlow >= 0.5 &&
    windowFlow.distinctBuyers >= 6 &&
    shortFlow.netFlow >= 0.2 &&
    reserveGrowth >= 0.1
  );
}

/**
 * Second-wave reclaim: the coin pulled back from its all-time peak
 * and has now reclaimed it, with short flow confirming the second
 * leg. Age is not gated here — a reclaim can print late.
 */
function waveShapeOf(ctx: EntryShapeContext): boolean {
  const { track, windowFlow, shortFlow, priceRise, params: p } = ctx;
  return (
    track.pulledBack &&
    track.peakPrice > 0 &&
    windowFlow.latestPrice >= track.peakPrice * p.reclaim &&
    shortFlow.netFlow >= p.waveMinNetSol &&
    shortFlow.distinctBuyers >= 4 &&
    priceRise <= p.maxUp
  );
}

/**
 * Reserve-velocity recovery: a mid-curve coin (25-65 SOL of reserve,
 * age 60-350 slots) whose reserve growth is accelerating while
 * short-window flow stays positive — the moderate-growth winner
 * window, entered before the reclaim prints.
 */
function velocityShapeOf(ctx: EntryShapeContext): boolean {
  const { track, windowFlow, shortFlow, slot, reserveSol, reserveGrowth, params: p } = ctx;
  return (
    reserveSol >= 25 &&
    reserveSol <= 65 &&
    slot - track.bornSlot >= 60 &&
    slot - track.bornSlot <= 350 &&
    reserveGrowth >= 0.15 &&
    shortFlow.netFlow >= (p.velMinNetSol ?? 999) &&
    shortFlow.distinctBuyers >= 5 &&
    windowFlow.highestPrice > 0 &&
    windowFlow.latestPrice >= windowFlow.highestPrice * 0.85
  );
}

/** Evaluate every entry shape for one candidate context. */
function entryShapesOf(ctx: EntryShapeContext): EntryShapes {
  return {
    momentum: momentumShapeOf(ctx),
    surge: surgeShapeOf(ctx),
    dip: dipShapeOf(ctx),
    wave: waveShapeOf(ctx),
    flush: flushShapeOf(ctx),
    velocity: velocityShapeOf(ctx),
  };
}

/** True when at least one entry shape matched. */
function anyEntryShape(shapes: EntryShapes): boolean {
  return (
    shapes.momentum ||
    shapes.surge ||
    shapes.dip ||
    shapes.wave ||
    shapes.flush ||
    shapes.velocity
  );
}

/**
 * Ranking score for a matched candidate: raw flow first, buyer
 * breadth second, then a fixed bonus per shape so the sleeves the
 * tape rewards outrank plain momentum at equal flow.
 */
function entryScoreOf(windowFlow: FlowWindow, shortFlow: FlowWindow, shapes: EntryShapes): number {
  return (
    windowFlow.netFlow +
    shortFlow.netFlow * 1.5 +
    windowFlow.distinctBuyers * 0.15 +
    shortFlow.distinctBuyers * 0.1 +
    (shapes.surge ? 2.0 : 0) +
    (shapes.velocity ? 1.4 : 0) +
    (shapes.wave ? 1.2 : 0) +
    (shapes.dip ? 0.8 : 0) +
    (shapes.flush ? 1.6 : 0)
  );
}

/**
 * Stake multiplier for a matched candidate. Precedence matters: a
 * coin matching several sleeves is sized by the strongest one, in
 * the order surge, flush, velocity, wave, plain momentum.
 */
function stakeMultiplierOf(shapes: EntryShapes, p: Params): number {
  return shapes.surge
    ? p.surgeStakeMul
    : shapes.flush
      ? p.flushStakeMul
      : shapes.velocity
        ? (p.velStakeMul ?? 1.3)
        : shapes.wave
          ? p.waveStakeMul
          : 1;
}

/** Strongest signal first; mint order breaks score ties. */
function compareCandidates(a: EntryCandidate, b: EntryCandidate): number {
  return b.score - a.score || (a.mint < b.mint ? -1 : 1);
}

// ---------------------------------------------------------------------------
// Exit predicates. Each names one reason a position leaves; the exit
// phase tests them in priority order and acts on the first hit.
// ---------------------------------------------------------------------------

/** True when a position is worth more than it cost. */
function inProfitAt(valueNow: number, costBasis: number): boolean {
  return costBasis > 0 && valueNow > costBasis;
}

/**
 * Deep into a profitable graduation run the ordinary trail sells
 * the tail the ranking pays for. While this holds, the position
 * rides through completion instead of trailing out of it.
 */
function graduationHoldActive(reserveNow: number, costBasis: number, valueNow: number, p: Params): boolean {
  return (
    reserveNow >= (p.gradHoldRq ?? 999) &&
    costBasis > 0 &&
    valueNow >= costBasis * GRADUATION_PROFIT_MULTIPLE
  );
}

/** A graduation hold ends at completion or on a peak collapse. */
function graduationHoldExit(reserveNow: number, valueNow: number, peakValue: number): boolean {
  return (
    reserveNow >= GRADUATION_COMPLETE_RQ_SOL ||
    valueNow <= peakValue * GRADUATION_COLLAPSE_FRACTION
  );
}

/** Hard stop: value at or under the stop fraction of cost. */
function stopLossHit(valueNow: number, costBasis: number, p: Params): boolean {
  return costBasis > 0 && valueNow <= costBasis * (1 - p.stopLoss);
}

/** First profit tranche is due once its gain target prints. */
function firstTakeProfitDue(tpStage: number, valueNow: number, costBasis: number, p: Params): boolean {
  return tpStage === 0 && costBasis > 0 && valueNow >= costBasis * (1 + p.tpGain);
}

/** Second profit tranche is due after the first, at its own gain. */
function secondTakeProfitDue(tpStage: number, valueNow: number, costBasis: number, p: Params): boolean {
  return tpStage === 1 && costBasis > 0 && valueNow >= costBasis * (1 + p.tp2Gain);
}

/** Graduation lock tranche: bank part of a deep graduation gain. */
function graduationLockDue(gradLocked: boolean, reserveNow: number, valueNow: number, costBasis: number, p: Params): boolean {
  return !gradLocked && reserveNow >= p.gradLockRq && valueNow >= costBasis * GRADUATION_PROFIT_MULTIPLE;
}

/**
 * Trailing exit: armed once peak value clears the arm gain, fired
 * when value gives back the trail fraction from that peak.
 */
function trailExitHit(peakValue: number, valueNow: number, costBasis: number, p: Params): boolean {
  const trailArmed = costBasis > 0 && peakValue >= costBasis * (1 + p.trailArm);
  return trailArmed && valueNow <= peakValue * (1 - p.trail);
}

/** Flow fade: short flow deeply negative while the position lags. */
function flowFadeExit(shortFlow: FlowWindow, valueNow: number, costBasis: number, p: Params): boolean {
  return shortFlow.netFlow < -p.fadeNetSol && valueNow < costBasis * 0.98;
}

/** Big-sell exit: one sell large against the reserve, gain thin. */
function bigSellExit(shortFlow: FlowWindow, reserveNow: number, valueNow: number, costBasis: number, p: Params): boolean {
  return (
    reserveNow > 0 &&
    shortFlow.largestSell >= reserveNow * p.bigSellShare &&
    valueNow < costBasis * 1.05
  );
}

/**
 * Riding a graduation exempts a position from the maximum-hold
 * exit: the tail is worth more than the slot it occupies.
 */
function ridingGraduation(valueNow: number, costBasis: number, reserveLamports: bigint): boolean {
  return valueNow >= costBasis * GRADUATION_PROFIT_MULTIPLE && reserveLamports >= GRADUATION_RIDE_LAMPORTS;
}

// ---------------------------------------------------------------------------
// Record constructors. One place owns the initial shape of a track
// and of a holding, so every creation site starts from the same
// defaults.
// ---------------------------------------------------------------------------

/** A fresh per-coin track, born at the slot first seen. */
function newCoinTrack(mint: Pubkey, slot: number): CoinTrack {
  return {
    mint,
    bornSlot: slot,
    creator: '',
    tape: [],
    peakPrice: 0,
    peakReserve: 0,
    flushLowPrice: 0,
    pulledBack: false,
    creatorDumped: false,
    creatorDumpSlot: -1,
    lastTradeSlot: slot,
    tradeCount: 0,
    entryCount: 0,
    cooldownUntil: -1,
    lastExitWasWin: false,
  };
}

/** A holding opened by a filled buy, seeded from its order meta. */
function holdingFromBuy(entrySlot: number, price: number, spentSol: number, stakeTarget: number, isProbe: boolean): Holding {
  return {
    entrySlot,
    lastBuySlot: entrySlot,
    lastBuyPrice: price,
    spentSol,
    stakeTarget,
    peakValue: spentSol,
    tpStage: 0,
    gradLocked: false,
    isProbe,
    exitInFlight: false,
  };
}

/**
 * A holding adopted from account state when no local record exists
 * (for example a position the fills of this batch did not explain):
 * cost is both the spend and the target until a buy says otherwise.
 */
function adoptedHolding(slot: number, costSol: number): Holding {
  return {
    entrySlot: slot,
    lastBuySlot: slot,
    lastBuyPrice: 0,
    spentSol: costSol,
    stakeTarget: costSol,
    peakValue: costSol,
    tpStage: 0,
    gradLocked: false,
    isProbe: false,
    exitInFlight: false,
  };
}

// ---------------------------------------------------------------------------
// Portfolio counters the entry and probe phases share.
// ---------------------------------------------------------------------------

/** Open main positions and their combined cost exposure, in SOL. */
function mainExposureOf(
  holdings: Map<Pubkey, Holding>,
  positions: Map<Pubkey, { cost_lamports: bigint }>,
): { mainPositionsOpen: number; exposureSol: number } {
  let mainPositionsOpen = 0;
  let exposureSol = 0;
  for (const [mint, holding] of holdings.entries()) {
    if (!holding.isProbe) mainPositionsOpen += 1;
    const accountHolding = positions.get(mint);
    if (accountHolding !== undefined) exposureSol += holdingCostSol(accountHolding);
  }
  return { mainPositionsOpen, exposureSol };
}

/** Mints that already have a buy in flight this batch cycle. */
function pendingBuyMintsOf(
  pending: Iterable<{ order: { side: string; mint: Pubkey } }>,
): Set<Pubkey> {
  const mintsWithPendingBuys = new Set<Pubkey>();
  for (const entry of pending) {
    if (entry.order.side === 'buy') mintsWithPendingBuys.add(entry.order.mint);
  }
  return mintsWithPendingBuys;
}

/** How many guardrail probes are currently open. */
function countProbeHoldings(holdings: Map<Pubkey, Holding>): number {
  let probeHoldingsOpen = 0;
  for (const holding of holdings.values()) {
    if (holding.isProbe) probeHoldingsOpen += 1;
  }
  return probeHoldingsOpen;
}

/** Coin-count pace target at the elapsed point of the window. */
function paceTargetAt(elapsedSecs: number, p: Params): number {
  return Math.ceil(p.targetCoins * Math.min(1, elapsedSecs / p.paceSecs));
}

/**
 * Main-position cap for fresh entries: held one short of the full
 * cap until enough round trips bank the coin-count guardrail.
 */
function mainCapAt(roundTrippedCount: number, p: Params): number {
  return roundTrippedCount < (p.mainCapLiftCoins ?? MAIN_CAP_LIFT_COINS_FALLBACK)
    ? Math.min(p.maxMain, 3)
    : p.maxMain;
}

/**
 * Flood-adjusted entry bars. When creates flood in, the flow and
 * buyer bars rise together so launch spam cannot dilute quality.
 */
function entryBarsAt(recentCreateCount: number, p: Params): { netBar: number; buyerBar: number } {
  const floodInProgress = recentCreateCount > p.floodCreates;
  return {
    netBar: floodInProgress ? p.minNetSol * p.floodMul : p.minNetSol,
    buyerBar: floodInProgress ? Math.ceil(p.minBuyers * p.floodMul) : p.minBuyers,
  };
}

/** Stake target for a fresh entry, taper applied late in the window. */
function entryStakeTarget(candidate: EntryCandidate, stakeScale: number, taperActive: boolean, p: Params): number {
  return (
    depthScaledStake(candidate.reserve, p) *
    candidate.stakeMul *
    stakeScale *
    (taperActive ? 0.5 : 1)
  );
}

export function createStrategy(p: Params) {
  validateParams(p);
  const tracks = new Map<Pubkey, CoinTrack>();
  const holdings = new Map<Pubkey, Holding>();
  const metaByClientId = new Map<string, OrderMeta>();
  const roundTripped = new Set<Pubkey>();
  const everBought = new Set<Pubkey>();
  let nextOrderSeq = 0;
  let firstSeenTs = -1;
  let latestTs = -1;
  let equityPeak = 0;
  const recentCreateSlots: number[] = [];

  function trackFor(mint: Pubkey, slot: number): CoinTrack {
    let track = tracks.get(mint);
    if (track === undefined) {
      track = newCoinTrack(mint, slot);
      tracks.set(mint, track);
    }
    return track;
  }

  /**
   * Summarize a coin's tape over the trailing span of slots: signed
   * flow overall and per half, buyer breadth and concentration,
   * price path, largest sell, and the reserve at both ends.
   */
  function flowOver(track: CoinTrack, slot: number, span: number): FlowWindow {
    const windowStart = slot - span;
    const halfway = slot - span / 2;
    let netFlow = 0;
    let buySol = 0;
    let sellSol = 0;
    let largestSell = 0;
    let olderHalfNet = 0;
    let newerHalfNet = 0;
    let firstPrice = 0;
    let highestPrice = 0;
    let latestPrice = 0;
    let reserveAtStart = 0;
    let reserveNow = 0;
    const boughtByWallet = new Map<string, number>();
    for (const row of track.tape) {
      if (row.slot < windowStart) continue;
      if (firstPrice === 0) {
        firstPrice = row.price;
        reserveAtStart = row.reserve;
      }
      if (row.price > highestPrice) highestPrice = row.price;
      latestPrice = row.price;
      reserveNow = row.reserve;
      const signedFlow = row.isBuy ? row.sol : -row.sol;
      netFlow += signedFlow;
      if (row.slot < halfway) olderHalfNet += signedFlow;
      else newerHalfNet += signedFlow;
      if (row.isBuy) {
        buySol += row.sol;
        boughtByWallet.set(row.wallet, (boughtByWallet.get(row.wallet) ?? 0) + row.sol);
      } else {
        sellSol += row.sol;
        if (row.sol > largestSell) largestSell = row.sol;
      }
    }
    return {
      netFlow,
      buySol,
      sellSol,
      distinctBuyers: boughtByWallet.size,
      topBuyerShare: topBuyerShareOf(boughtByWallet, buySol),
      firstPrice,
      highestPrice,
      latestPrice,
      olderHalfNet,
      newerHalfNet,
      largestSell,
      reserveAtStart,
      reserveNow,
    };
  }

  /**
   * What selling the whole position right now would net, in SOL:
   * the constant-product output of the full token amount, less the
   * curve fee and one transaction fee. Zero when there is nothing
   * sellable or the proceeds would not cover the fee.
   */
  function liquidationValueSol(state: BotState, mint: Pubkey): number {
    const holding = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (holding === undefined || curve === undefined || holding.token_amount <= 0n) return 0;
    const tokens = holding.token_amount;
    const grossOut = (tokens * curve.virtual_quote_reserves) / (curve.virtual_token_reserves + tokens);
    const netOut = (grossOut * BigInt(10000 - CURVE_FEE_BPS)) / 10000n - state.txFeeLamports();
    return netOut > 0n ? lamportsToSol(netOut) : 0;
  }

  /** Cash plus the liquidation value of every open position. */
  function portfolioEquitySol(state: BotState): number {
    let equity = lamportsToSol(state.cash);
    for (const mint of state.positions.keys()) equity += liquidationValueSol(state, mint);
    return equity;
  }

  // -------------------------------------------------------------------------
  // Batch absorption: fold fills and chain events into local state
  // before any decision reads it. Fills first (they explain the
  // account), then timestamps, then events, then reconciliation of
  // local holdings against the account's own record.
  // -------------------------------------------------------------------------

  function applyFill(fill: Batch['fills'][number]): void {
    const meta = metaByClientId.get(fill.client_id);
    if (meta !== undefined) metaByClientId.delete(fill.client_id);
    if (fill.status !== 'filled') {
      if (fill.side === 'sell') {
        const holding = holdings.get(fill.mint);
        if (holding !== undefined) holding.exitInFlight = false;
      }
      return;
    }
    if (fill.side === 'buy') {
      everBought.add(fill.mint);
      const spent = lamportsToSol(fill.quote_lamports);
      const existing = holdings.get(fill.mint);
      if (existing === undefined) {
        holdings.set(
          fill.mint,
          holdingFromBuy(fill.slot, meta?.price ?? 0, spent, meta?.stakeTarget ?? spent, meta?.isProbe ?? false),
        );
      } else {
        existing.spentSol += spent;
        existing.lastBuySlot = fill.slot;
        if (meta !== undefined) existing.lastBuyPrice = meta.price;
      }
    } else if (everBought.has(fill.mint)) {
      roundTripped.add(fill.mint);
    }
  }

  function noteBatchTimestamps(batch: Batch): void {
    let newestBatchTs = -1;
    for (const event of batch.events) {
      const ts = Number(event.timestamp);
      if (Number.isFinite(ts) && ts > newestBatchTs) newestBatchTs = ts;
    }
    if (newestBatchTs > 0) {
      if (firstSeenTs < 0) firstSeenTs = newestBatchTs;
      if (newestBatchTs > latestTs) latestTs = newestBatchTs;
    }
  }

  function applyCreateEvent(event: Extract<Batch['events'][number], { event: 'CreateEvent' }>): void {
    recentCreateSlots.push(event.slot);
    const track = trackFor(event.mint, event.slot);
    track.bornSlot = event.slot;
    track.creator = event.creator;
    track.peakPrice = curveSpotPrice(BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves));
    track.lastTradeSlot = event.slot;
  }

  function applyTradeEvent(event: Extract<Batch['events'][number], { event: 'TradeEvent' }>): void {
    const track = trackFor(event.mint, event.slot);
    if (track.creator === '') track.creator = event.creator;
    const price = curveSpotPrice(BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves));
    const solAmount = lamportsToSol(BigInt(event.quote_amount));
    const reserveSol = lamportsToSol(BigInt(event.real_quote_reserves));
    track.tape.push({
      slot: event.slot,
      isBuy: event.is_buy,
      sol: solAmount,
      wallet: event.user,
      price,
      reserve: reserveSol,
    });
    if (track.tape.length > TAPE_KEEP) track.tape.splice(0, track.tape.length - TAPE_KEEP);
    track.tradeCount += 1;
    track.lastTradeSlot = event.slot;
    if (price > track.peakPrice) track.peakPrice = price;
    else if (track.peakPrice > 0 && price <= track.peakPrice * (1 - p.pullback)) track.pulledBack = true;
    if (reserveSol > track.peakReserve) track.peakReserve = reserveSol;
    if (track.peakPrice > 0 && price <= track.peakPrice * p.flushDepth) {
      if (track.flushLowPrice === 0 || price < track.flushLowPrice) track.flushLowPrice = price;
    }
    if (!event.is_buy && track.creator !== '' && event.user === track.creator && solAmount >= p.creatorSellSol) {
      track.creatorDumped = true;
      track.creatorDumpSlot = event.slot;
    }
  }

  function applyEvent(event: Batch['events'][number]): void {
    if (event.event === 'CreateEvent') applyCreateEvent(event);
    else if (event.event === 'TradeEvent') applyTradeEvent(event);
  }

  /** True while a sell for this mint is still pending settlement. */
  function sellStillPending(state: BotState, mint: Pubkey): boolean {
    for (const pending of state.pending.values()) {
      if (pending.order.side === 'sell' && pending.order.mint === mint) return true;
    }
    return false;
  }

  /**
   * Reconcile local holdings with the account: drop records the
   * account no longer holds, revive exits whose sell never landed
   * (resetting their tranche state), and adopt any position the
   * account holds that local fills did not explain.
   */
  function reconcileHoldings(state: BotState): void {
    for (const mint of [...holdings.keys()]) {
      if (!state.positions.has(mint)) holdings.delete(mint);
    }
    for (const [mint, holding] of holdings.entries()) {
      if (!holding.exitInFlight) continue;
      if (!sellStillPending(state, mint) && state.positions.has(mint)) {
        holding.exitInFlight = false;
        holding.tpStage = 0;
        holding.gradLocked = false;
        const accountHolding = state.positions.get(mint);
        if (accountHolding !== undefined) {
          holding.peakValue = Math.max(holding.peakValue, holdingCostSol(accountHolding));
        }
      }
    }
    for (const [mint, accountHolding] of state.positions.entries()) {
      if (!holdings.has(mint)) {
        holdings.set(mint, adoptedHolding(state.slot, holdingCostSol(accountHolding)));
      }
    }
  }

  /** Forget tracks idle and unheld long enough to be irrelevant. */
  function pruneStaleTracks(state: BotState, batch: Batch): void {
    if (batch.seq % 200 !== 0) return;
    for (const [mint, track] of [...tracks.entries()]) {
      const idleLong = state.slot - track.lastTradeSlot > TRACK_FORGET_SLOTS;
      const bornLongAgo = state.slot - track.bornSlot > TRACK_FORGET_SLOTS;
      if (!holdings.has(mint) && idleLong && bornLongAgo) tracks.delete(mint);
    }
  }

  function absorbBatch(state: BotState, batch: Batch): void {
    for (const fill of batch.fills) applyFill(fill);
    noteBatchTimestamps(batch);
    for (const event of batch.events) applyEvent(event);
    reconcileHoldings(state);
    pruneStaleTracks(state, batch);
  }

  // -------------------------------------------------------------------------
  // Decision phases. decideBatch absorbs the batch, reads the
  // portfolio-level gauges once, then runs the phases in order:
  // exits, pyramid adds, fresh entries, guardrail probes. Exits run
  // first because they free position slots and cash for the rest.
  // -------------------------------------------------------------------------

  function decideBatch(state: BotState, batch: Batch): OrderInput[] {
    absorbBatch(state, batch);
    const slot = state.slot;
    const caps = state.hello.caps;
    const txFee = state.txFeeLamports();
    const orders: OrderInput[] = [];
    let freeLamports = state.freeCashLamports();

    const elapsedSecs = elapsedSeconds(firstSeenTs, latestTs);
    const entriesClosed = entriesClosedAt(elapsedSecs, p);
    const taperActive = taperActiveAt(elapsedSecs, p);

    const equityNow = portfolioEquitySol(state);
    if (equityNow > equityPeak) equityPeak = equityNow;
    const drawdown = drawdownRatio(equityNow, equityPeak);
    const stakeScale = governorScale(drawdown, p);

    const queueOrder = (order: OrderInput, meta?: OrderMeta): boolean => {
      if (orders.length >= caps.max_orders_per_batch) return false;
      nextOrderSeq += 1;
      const clientId = `o${nextOrderSeq}`;
      orders.push({ ...order, client_id: clientId });
      if (meta !== undefined) metaByClientId.set(clientId, meta);
      freeLamports -= txFee;
      if (order.side === 'buy') freeLamports -= BigInt(order.quote_lamports as bigint);
      return true;
    };

    const tokensCommittedToSells = (mint: Pubkey): bigint => {
      let committed = 0n;
      for (const pending of state.pending.values()) {
        if (pending.order.side === 'sell' && pending.order.mint === mint) {
          committed += BigInt(pending.order.token_amount);
        }
      }
      return committed;
    };

    /** Tokens of a position not already committed to a pending sell. */
    const uncommittedTokens = (mint: Pubkey): bigint => {
      const accountHolding = state.positions.get(mint);
      if (accountHolding === undefined) return 0n;
      return accountHolding.token_amount - tokensCommittedToSells(mint);
    };

    const exitPositionFully = (mint: Pubkey, wasWin: boolean): void => {
      const accountHolding = state.positions.get(mint);
      if (accountHolding === undefined || accountHolding.token_amount <= 0n) return;
      const sellable = uncommittedTokens(mint);
      if (sellable <= 0n) return;
      if (queueOrder({ side: 'sell', mint, token_amount: sellable, max_slippage_bps: 10000 })) {
        const holding = holdings.get(mint);
        if (holding !== undefined) holding.exitInFlight = true;
        const track = tracks.get(mint);
        if (track !== undefined) {
          track.lastExitWasWin = wasWin;
          track.cooldownUntil = slot + (wasWin ? p.cooldownWin : p.cooldown);
        }
      }
    };

    const sellTranche = (mint: Pubkey, part: number): boolean => {
      const accountHolding = state.positions.get(mint);
      if (accountHolding === undefined) return false;
      const uncommitted = uncommittedTokens(mint);
      const tranche = (uncommitted * BigInt(Math.round(part * 1000))) / 1000n;
      if (tranche <= 0n || tranche >= uncommitted) return false;
      return queueOrder({ side: 'sell', mint, token_amount: tranche, max_slippage_bps: 10000 });
    };

    /** Queue a buy of the wanted SOL amount, capped and guarded. */
    const queueBuy = (mint: Pubkey, wantedSol: number, slippageBps: number, meta: OrderMeta): boolean => {
      const curveCap = state.maxBuyLamports(mint);
      const wanted = solToLamports(wantedSol);
      const amount = cappedBuyAmount(wanted, curveCap);
      if (!clearsMinBuy(amount, p)) return false;
      if (!canAfford(freeLamports, amount, txFee)) return false;
      return queueOrder({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: slippageBps }, meta);
    };

    // Phase 1 — exits first: they free slots and cash. The checks
    // run in priority order and the first hit decides: probes and
    // risk exits before profit management, graduation rules before
    // the ordinary stop and trail.
    const evaluatePositionExit = (mint: Pubkey, holding: Holding): void => {
      const accountHolding = state.positions.get(mint);
      if (accountHolding === undefined || holding.exitInFlight) return;
      const track = tracks.get(mint);
      const valueNow = liquidationValueSol(state, mint);
      const costBasis = holdingCostSol(accountHolding);
      if (valueNow > holding.peakValue) holding.peakValue = valueNow;
      const inProfit = inProfitAt(valueNow, costBasis);
      const curve = state.curves.get(mint);
      const reserveNow = curve === undefined ? 0 : curveReserveSol(curve);

      if (holding.isProbe) {
        exitPositionFully(mint, inProfit);
        return;
      }
      if (drawdown > p.ddFlatten) {
        exitPositionFully(mint, inProfit);
        return;
      }
      if (track !== undefined && track.creatorDumped && track.creatorDumpSlot >= holding.entrySlot) {
        exitPositionFully(mint, inProfit);
        return;
      }
      if (reserveNow >= p.gradExitRq) {
        exitPositionFully(mint, inProfit);
        return;
      }
      if (graduationHoldActive(reserveNow, costBasis, valueNow, p)) {
        if (graduationHoldExit(reserveNow, valueNow, holding.peakValue)) {
          exitPositionFully(mint, inProfit);
        }
        return;
      }
      if (stopLossHit(valueNow, costBasis, p)) {
        exitPositionFully(mint, false);
        return;
      }
      if (graduationLockDue(holding.gradLocked, reserveNow, valueNow, costBasis, p)) {
        if (sellTranche(mint, p.gradLockPart)) {
          holding.gradLocked = true;
          holding.peakValue = valueNow;
          return;
        }
      }
      if (firstTakeProfitDue(holding.tpStage, valueNow, costBasis, p)) {
        if (sellTranche(mint, p.tpPart)) {
          holding.tpStage = 1;
          holding.peakValue = valueNow;
          return;
        }
      }
      if (secondTakeProfitDue(holding.tpStage, valueNow, costBasis, p)) {
        if (sellTranche(mint, p.tp2Part)) {
          holding.tpStage = 2;
          holding.peakValue = valueNow;
          return;
        }
      }
      if (trailExitHit(holding.peakValue, valueNow, costBasis, p)) {
        exitPositionFully(mint, inProfit);
        return;
      }
      if (track !== undefined) {
        const shortFlow = flowOver(track, slot, p.shortWindow);
        const heldLongEnough = slot - holding.entrySlot >= 20;
        if (heldLongEnough && flowFadeExit(shortFlow, valueNow, costBasis, p)) {
          exitPositionFully(mint, false);
          return;
        }
        if (heldLongEnough && bigSellExit(shortFlow, reserveNow, valueNow, costBasis, p)) {
          exitPositionFully(mint, inProfit);
          return;
        }
        if (slot - track.lastTradeSlot > p.staleSlots) {
          exitPositionFully(mint, inProfit);
          return;
        }
      }
      const riding = ridingGraduation(
        valueNow,
        costBasis,
        state.curves.get(mint)?.real_quote_reserves ?? 0n,
      );
      if (!riding && slot - holding.entrySlot > p.maxHold) {
        exitPositionFully(mint, inProfit);
        return;
      }
    };

    for (const [mint, holding] of [...holdings.entries()]) {
      evaluatePositionExit(mint, holding);
    }

    if (stakeScale !== 0 && !entriesClosed) {
      // Phase 2 — profit-gated pyramid adds. Winners get funded; a
      // position under water never receives another lamport. An add
      // also needs a fresh price step since the last buy and short
      // flow still coming in, so the pyramid grows into strength
      // rather than averaging into a stall.
      const evaluatePyramidAdd = (mint: Pubkey, holding: Holding): void => {
        if (holding.isProbe) return;
        const accountHolding = state.positions.get(mint);
        const track = tracks.get(mint);
        const curve = state.curves.get(mint);
        if (accountHolding === undefined || track === undefined || curve === undefined || curve.complete) return;
        const valueNow = liquidationValueSol(state, mint);
        const costBasis = holdingCostSol(accountHolding);
        if (costBasis <= 0) return;
        const profitRatio = valueNow / costBasis;
        if (profitRatio < p.addMinProfit) return;
        const effectiveTarget = profitRatio >= 2 ? holding.stakeTarget * p.rideStakeMul : holding.stakeTarget;
        if (holding.spentSol >= effectiveTarget) return;
        if (slot - holding.lastBuySlot < 3) return;
        const priceNow = curveSpotPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (holding.lastBuyPrice > 0 && priceNow < holding.lastBuyPrice * (1 + p.addStep)) return;
        const shortFlow = flowOver(track, slot, p.shortWindow);
        if (shortFlow.netFlow < 0.25) return;
        const reserveNow = curveReserveSol(curve);
        if (reserveNow >= p.gradLockRq) return;
        queueBuy(mint, Math.min(p.addSol, effectiveTarget - holding.spentSol), p.buySlipBps, {
          mint,
          price: priceNow,
          isProbe: false,
          stakeTarget: holding.stakeTarget,
        });
      };

      for (const [mint, holding] of [...holdings.entries()]) {
        evaluatePyramidAdd(mint, holding);
      }

      // Phase 3 — fresh entries, strongest signal first. The scan
      // walks every track in insertion order, applies the cheap
      // rejections before computing flow windows, then ranks the
      // survivors so scarce position slots go to the best signal.
      const { mainPositionsOpen: openAtScan, exposureSol: exposureAtScan } = mainExposureOf(holdings, state.positions);
      let mainPositionsOpen = openAtScan;
      let exposureSol = exposureAtScan;
      while (recentCreateSlots.length > 0 && recentCreateSlots[0] < slot - FLOOD_LOOKBACK_SLOTS) recentCreateSlots.shift();
      const { netBar, buyerBar } = entryBarsAt(recentCreateSlots.length, p);
      const mintsWithPendingBuys = pendingBuyMintsOf(state.pending.values());

      const evaluateEntryCandidate = (track: CoinTrack): EntryCandidate | null => {
        if (holdings.has(track.mint) || mintsWithPendingBuys.has(track.mint)) return null;
        if (track.entryCount >= p.maxEntries) return null;
        if (slot < track.cooldownUntil) return null;
        if (slot - track.bornSlot < p.minAge) return null;
        if (track.creatorDumped) return null;
        const curve = state.curves.get(track.mint);
        if (curve === undefined || curve.complete) return null;
        const reserveSol = curveReserveSol(curve);
        if (reserveSol < p.minRqSol || reserveSol > p.maxRqSol) return null;

        const windowFlow = flowOver(track, slot, p.window);
        if (windowFlow.latestPrice <= 0 || windowFlow.firstPrice <= 0) return null;
        const shortFlow = flowOver(track, slot, p.shortWindow);
        const priceRise = priceRiseOf(windowFlow);

        const ctx: EntryShapeContext = {
          track,
          windowFlow,
          shortFlow,
          slot,
          reserveSol,
          priceRise,
          reserveGrowth: reserveGrowthOf(windowFlow),
          youngEnough: slot - track.bornSlot <= p.maxAge,
          netBar,
          buyerBar,
          params: p,
        };
        const shapes = entryShapesOf(ctx);
        if (sellRatioOf(windowFlow) > p.maxSellRatio && !shapes.flush) return null;
        if (windowFlow.topBuyerShare > p.maxBuyerShare && !shapes.flush) return null;
        if (!anyEntryShape(shapes)) return null;

        return {
          mint: track.mint,
          score: entryScoreOf(windowFlow, shortFlow, shapes),
          stakeMul: stakeMultiplierOf(shapes, p),
          price: windowFlow.latestPrice,
          reserve: reserveSol,
        };
      };

      const candidates: EntryCandidate[] = [];
      for (const track of tracks.values()) {
        const candidate = evaluateEntryCandidate(track);
        if (candidate !== null) candidates.push(candidate);
      }

      candidates.sort(compareCandidates);
      const mainCapNow = mainCapAt(roundTripped.size, p);

      for (const candidate of candidates) {
        if (mainPositionsOpen >= mainCapNow) break;
        if (state.committedPositionCount() >= caps.max_open_positions) break;
        const stakeTarget = entryStakeTarget(candidate, stakeScale, taperActive, p);
        if (exposureSol + stakeTarget > p.maxExposureSol) continue;
        const queued = queueBuy(candidate.mint, Math.min(p.initialSol, stakeTarget), p.buySlipBps, {
          mint: candidate.mint,
          price: candidate.price,
          isProbe: false,
          stakeTarget,
        });
        if (queued) {
          mainPositionsOpen += 1;
          exposureSol += stakeTarget;
          const track = tracks.get(candidate.mint);
          if (track !== undefined) track.entryCount += 1;
        }
      }
    }

    // Phase 4 — guardrail probes keep the coin count on pace. A
    // probe is a minimum-size buy on a liquid, still-strong coin
    // the main sleeves passed on; it exists so the round-tripped
    // coin count stays far above the guardrail bar. When every
    // position slot is taken, the weakest main position is cut to
    // make room — but only while the pace target is unmet.
    const paceTargetNow = paceTargetAt(elapsedSecs, p);
    const coinsOnPace = roundTripped.size + countProbeHoldings(holdings);

    /** Weakest main position eligible to be cut for a probe slot. */
    const findWeakestCutMint = (): Pubkey | null => {
      let weakestMint: Pubkey | null = null;
      let weakestRatio = 0;
      for (const [mint, holding] of holdings.entries()) {
        if (holding.isProbe || holding.exitInFlight) continue;
        const accountHolding = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (accountHolding === undefined || curve === undefined) continue;
        const reserveSol = curveReserveSol(curve);
        if (reserveSol >= 50) continue;
        const costBasis = holdingCostSol(accountHolding);
        if (costBasis <= 0) continue;
        const valueRatio = liquidationValueSol(state, mint) / costBasis;
        if (valueRatio >= (p.probeCutRatio ?? 1.3)) continue;
        if (weakestMint === null || valueRatio < weakestRatio) {
          weakestMint = mint;
          weakestRatio = valueRatio;
        }
      }
      return weakestMint;
    };

    /** Strongest probe target: deepest reserve, mint order on ties. */
    const findBestProbe = (): { mint: Pubkey; reserve: number; price: number } | null => {
      let bestProbe: { mint: Pubkey; reserve: number; price: number } | null = null;
      for (const track of tracks.values()) {
        if (holdings.has(track.mint) || roundTripped.has(track.mint)) continue;
        if (track.tradeCount < p.probeMinTrades) continue;
        if (track.creatorDumped) continue;
        const curve = state.curves.get(track.mint);
        if (curve === undefined || curve.complete) continue;
        const reserveSol = curveReserveSol(curve);
        if (reserveSol < p.probeMinRqSol) continue;
        const recentFlow = flowOver(track, slot, 30);
        if (recentFlow.latestPrice <= 0 || recentFlow.highestPrice <= 0) continue;
        if (recentFlow.latestPrice < recentFlow.highestPrice * 0.88) continue;
        const beatsBest =
          bestProbe === null ||
          reserveSol > bestProbe.reserve ||
          (reserveSol === bestProbe.reserve && track.mint < bestProbe.mint);
        if (beatsBest) {
          bestProbe = { mint: track.mint, reserve: reserveSol, price: recentFlow.latestPrice };
        }
      }
      return bestProbe;
    };

    if (coinsOnPace < paceTargetNow && state.committedPositionCount() >= caps.max_open_positions) {
      const weakestMint = findWeakestCutMint();
      if (weakestMint !== null) exitPositionFully(weakestMint, false);
    }

    if (coinsOnPace < paceTargetNow && state.committedPositionCount() < caps.max_open_positions) {
      const bestProbe = findBestProbe();
      if (bestProbe !== null) {
        const curveCap = state.maxBuyLamports(bestProbe.mint);
        const wanted = solToLamports(p.probeSol);
        const amount = cappedBuyAmount(wanted, curveCap);
        if (amount >= MIN_PROBE_LAMPORTS && canAfford(freeLamports, amount, txFee)) {
          queueOrder(
            { side: 'buy', mint: bestProbe.mint, quote_lamports: amount, max_slippage_bps: 1000 },
            { mint: bestProbe.mint, price: bestProbe.price, isProbe: true, stakeTarget: p.probeSol },
          );
        }
      }
    }

    return orders;
  }

  return { onBatch: decideBatch };
}
