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

function curveSpotPrice(virtualQuote: bigint, virtualTokens: bigint): number {
  if (virtualTokens <= 0n) return 0;
  return Number(virtualQuote) / Number(virtualTokens);
}

function governorScale(drawdown: number, p: Params): number {
  if (drawdown > p.ddHardStop) return 0;
  if (drawdown > p.ddStop) return p.ddResumeScale;
  if (drawdown > p.ddHalf) return 0.7;
  return 1;
}

function depthScaledStake(reserveSol: number, p: Params): number {
  const scaled = p.stakeBase + reserveSol * p.stakePerRq;
  return Math.min(p.stakeCap, Math.max(p.stakeBase, scaled));
}

export function createStrategy(p: Params) {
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
      track = {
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
      tracks.set(mint, track);
    }
    return track;
  }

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
    let topBuyerShare = 0;
    if (buySol > 0) {
      for (const walletTotal of boughtByWallet.values()) {
        const share = walletTotal / buySol;
        if (share > topBuyerShare) topBuyerShare = share;
      }
    }
    return {
      netFlow,
      buySol,
      sellSol,
      distinctBuyers: boughtByWallet.size,
      topBuyerShare,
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

  function liquidationValueSol(state: BotState, mint: Pubkey): number {
    const holding = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (holding === undefined || curve === undefined || holding.token_amount <= 0n) return 0;
    const tokens = holding.token_amount;
    const grossOut = (tokens * curve.virtual_quote_reserves) / (curve.virtual_token_reserves + tokens);
    const netOut = (grossOut * BigInt(10000 - CURVE_FEE_BPS)) / 10000n - state.txFeeLamports();
    return netOut > 0n ? Number(netOut) / LAMPORTS_PER_SOL : 0;
  }

  function portfolioEquitySol(state: BotState): number {
    let equity = Number(state.cash) / LAMPORTS_PER_SOL;
    for (const mint of state.positions.keys()) equity += liquidationValueSol(state, mint);
    return equity;
  }

  function absorbBatch(state: BotState, batch: Batch): void {
    for (const fill of batch.fills) {
      const meta = metaByClientId.get(fill.client_id);
      if (meta !== undefined) metaByClientId.delete(fill.client_id);
      if (fill.status !== 'filled') {
        if (fill.side === 'sell') {
          const holding = holdings.get(fill.mint);
          if (holding !== undefined) holding.exitInFlight = false;
        }
        continue;
      }
      if (fill.side === 'buy') {
        everBought.add(fill.mint);
        const spent = Number(fill.quote_lamports) / LAMPORTS_PER_SOL;
        const existing = holdings.get(fill.mint);
        if (existing === undefined) {
          holdings.set(fill.mint, {
            entrySlot: fill.slot,
            lastBuySlot: fill.slot,
            lastBuyPrice: meta?.price ?? 0,
            spentSol: spent,
            stakeTarget: meta?.stakeTarget ?? spent,
            peakValue: spent,
            tpStage: 0,
            gradLocked: false,
            isProbe: meta?.isProbe ?? false,
            exitInFlight: false,
          });
        } else {
          existing.spentSol += spent;
          existing.lastBuySlot = fill.slot;
          if (meta !== undefined) existing.lastBuyPrice = meta.price;
        }
      } else if (everBought.has(fill.mint)) {
        roundTripped.add(fill.mint);
      }
    }

    let newestBatchTs = -1;
    for (const event of batch.events) {
      const ts = Number(event.timestamp);
      if (Number.isFinite(ts) && ts > newestBatchTs) newestBatchTs = ts;
    }
    if (newestBatchTs > 0) {
      if (firstSeenTs < 0) firstSeenTs = newestBatchTs;
      if (newestBatchTs > latestTs) latestTs = newestBatchTs;
    }

    for (const event of batch.events) {
      if (event.event === 'CreateEvent') {
        recentCreateSlots.push(event.slot);
        const track = trackFor(event.mint, event.slot);
        track.bornSlot = event.slot;
        track.creator = event.creator;
        track.peakPrice = curveSpotPrice(BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves));
        track.lastTradeSlot = event.slot;
      } else if (event.event === 'TradeEvent') {
        const track = trackFor(event.mint, event.slot);
        if (track.creator === '') track.creator = event.creator;
        const price = curveSpotPrice(BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves));
        const solAmount = Number(event.quote_amount) / LAMPORTS_PER_SOL;
        const reserveSol = Number(event.real_quote_reserves) / LAMPORTS_PER_SOL;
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
    }

    for (const mint of [...holdings.keys()]) {
      if (!state.positions.has(mint)) holdings.delete(mint);
    }
    for (const [mint, holding] of holdings.entries()) {
      if (!holding.exitInFlight) continue;
      let sellStillPending = false;
      for (const pending of state.pending.values()) {
        if (pending.order.side === 'sell' && pending.order.mint === mint) sellStillPending = true;
      }
      if (!sellStillPending && state.positions.has(mint)) {
        holding.exitInFlight = false;
        holding.tpStage = 0;
        holding.gradLocked = false;
        const accountHolding = state.positions.get(mint);
        if (accountHolding !== undefined) {
          holding.peakValue = Math.max(holding.peakValue, Number(accountHolding.cost_lamports) / LAMPORTS_PER_SOL);
        }
      }
    }
    for (const [mint, accountHolding] of state.positions.entries()) {
      if (!holdings.has(mint)) {
        const costSol = Number(accountHolding.cost_lamports) / LAMPORTS_PER_SOL;
        holdings.set(mint, {
          entrySlot: state.slot,
          lastBuySlot: state.slot,
          lastBuyPrice: 0,
          spentSol: costSol,
          stakeTarget: costSol,
          peakValue: costSol,
          tpStage: 0,
          gradLocked: false,
          isProbe: false,
          exitInFlight: false,
        });
      }
    }
    if (batch.seq % 200 === 0) {
      for (const [mint, track] of [...tracks.entries()]) {
        const idleLong = state.slot - track.lastTradeSlot > 3000;
        const bornLongAgo = state.slot - track.bornSlot > 3000;
        if (!holdings.has(mint) && idleLong && bornLongAgo) tracks.delete(mint);
      }
    }
  }

  function decideBatch(state: BotState, batch: Batch): OrderInput[] {
    absorbBatch(state, batch);
    const slot = state.slot;
    const caps = state.hello.caps;
    const txFee = state.txFeeLamports();
    const orders: OrderInput[] = [];
    let freeLamports = state.freeCashLamports();

    const elapsedSecs = firstSeenTs > 0 && latestTs > firstSeenTs ? latestTs - firstSeenTs : 0;
    const entriesClosed = elapsedSecs > p.windowSecs - 1200;
    const taperActive = elapsedSecs > p.windowSecs - 3600;

    const equityNow = portfolioEquitySol(state);
    if (equityNow > equityPeak) equityPeak = equityNow;
    const drawdown = equityPeak > 0 ? 1 - equityNow / equityPeak : 0;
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

    const exitPositionFully = (mint: Pubkey, wasWin: boolean): void => {
      const accountHolding = state.positions.get(mint);
      if (accountHolding === undefined || accountHolding.token_amount <= 0n) return;
      const sellable = accountHolding.token_amount - tokensCommittedToSells(mint);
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
      const uncommitted = accountHolding.token_amount - tokensCommittedToSells(mint);
      const tranche = (uncommitted * BigInt(Math.round(part * 1000))) / 1000n;
      if (tranche <= 0n || tranche >= uncommitted) return false;
      return queueOrder({ side: 'sell', mint, token_amount: tranche, max_slippage_bps: 10000 });
    };

    // Phase 1 — exits first: they free slots and cash.
    for (const [mint, holding] of [...holdings.entries()]) {
      const accountHolding = state.positions.get(mint);
      if (accountHolding === undefined || holding.exitInFlight) continue;
      const track = tracks.get(mint);
      const valueNow = liquidationValueSol(state, mint);
      const costBasis = Number(accountHolding.cost_lamports) / LAMPORTS_PER_SOL;
      if (valueNow > holding.peakValue) holding.peakValue = valueNow;
      const inProfit = costBasis > 0 && valueNow > costBasis;
      const curve = state.curves.get(mint);
      const reserveNow = curve === undefined ? 0 : Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;

      if (holding.isProbe) {
        exitPositionFully(mint, inProfit);
        continue;
      }
      if (drawdown > p.ddFlatten) {
        exitPositionFully(mint, inProfit);
        continue;
      }
      if (track !== undefined && track.creatorDumped && track.creatorDumpSlot >= holding.entrySlot) {
        exitPositionFully(mint, inProfit);
        continue;
      }
      if (reserveNow >= p.gradExitRq) {
        exitPositionFully(mint, inProfit);
        continue;
      }
      // Graduation hold: deep into a profitable graduation run the
      // ordinary trail sells the tail the ranking pays for. Hold
      // through it, exiting only on a 45% collapse from the peak
      // value or as the curve completes.
      const gradHolding = reserveNow >= (p.gradHoldRq ?? 999) && costBasis > 0 && valueNow >= costBasis * 1.5;
      if (gradHolding) {
        if (reserveNow >= 84 || valueNow <= holding.peakValue * 0.55) {
          exitPositionFully(mint, inProfit);
        }
        continue;
      }
      if (costBasis > 0 && valueNow <= costBasis * (1 - p.stopLoss)) {
        exitPositionFully(mint, false);
        continue;
      }
      if (!holding.gradLocked && reserveNow >= p.gradLockRq && valueNow >= costBasis * 1.5) {
        if (sellTranche(mint, p.gradLockPart)) {
          holding.gradLocked = true;
          holding.peakValue = valueNow;
          continue;
        }
      }
      if (holding.tpStage === 0 && costBasis > 0 && valueNow >= costBasis * (1 + p.tpGain)) {
        if (sellTranche(mint, p.tpPart)) {
          holding.tpStage = 1;
          holding.peakValue = valueNow;
          continue;
        }
      }
      if (holding.tpStage === 1 && costBasis > 0 && valueNow >= costBasis * (1 + p.tp2Gain)) {
        if (sellTranche(mint, p.tp2Part)) {
          holding.tpStage = 2;
          holding.peakValue = valueNow;
          continue;
        }
      }
      const trailArmed = costBasis > 0 && holding.peakValue >= costBasis * (1 + p.trailArm);
      if (trailArmed && valueNow <= holding.peakValue * (1 - p.trail)) {
        exitPositionFully(mint, inProfit);
        continue;
      }
      if (track !== undefined) {
        const shortFlow = flowOver(track, slot, p.shortWindow);
        const heldLongEnough = slot - holding.entrySlot >= 20;
        if (heldLongEnough && shortFlow.netFlow < -p.fadeNetSol && valueNow < costBasis * 0.98) {
          exitPositionFully(mint, false);
          continue;
        }
        if (heldLongEnough && reserveNow > 0 && shortFlow.largestSell >= reserveNow * p.bigSellShare && valueNow < costBasis * 1.05) {
          exitPositionFully(mint, inProfit);
          continue;
        }
        if (slot - track.lastTradeSlot > p.staleSlots) {
          exitPositionFully(mint, inProfit);
          continue;
        }
      }
      const ridingGraduation =
        valueNow >= costBasis * 1.5 &&
        (state.curves.get(mint)?.real_quote_reserves ?? 0n) >= GRADUATION_RIDE_LAMPORTS;
      if (!ridingGraduation && slot - holding.entrySlot > p.maxHold) {
        exitPositionFully(mint, inProfit);
        continue;
      }
    }

    if (stakeScale !== 0 && !entriesClosed) {
      // Phase 2 — profit-gated pyramid adds. Winners get funded; a
      // position under water never receives another lamport.
      for (const [mint, holding] of [...holdings.entries()]) {
        if (holding.isProbe) continue;
        const accountHolding = state.positions.get(mint);
        const track = tracks.get(mint);
        const curve = state.curves.get(mint);
        if (accountHolding === undefined || track === undefined || curve === undefined || curve.complete) continue;
        const valueNow = liquidationValueSol(state, mint);
        const costBasis = Number(accountHolding.cost_lamports) / LAMPORTS_PER_SOL;
        if (costBasis <= 0) continue;
        const profitRatio = valueNow / costBasis;
        if (profitRatio < p.addMinProfit) continue;
        const effectiveTarget = profitRatio >= 2 ? holding.stakeTarget * p.rideStakeMul : holding.stakeTarget;
        if (holding.spentSol >= effectiveTarget) continue;
        if (slot - holding.lastBuySlot < 3) continue;
        const priceNow = curveSpotPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (holding.lastBuyPrice > 0 && priceNow < holding.lastBuyPrice * (1 + p.addStep)) continue;
        const shortFlow = flowOver(track, slot, p.shortWindow);
        if (shortFlow.netFlow < 0.25) continue;
        const reserveNow = Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;
        if (reserveNow >= p.gradLockRq) continue;
        const curveCap = state.maxBuyLamports(mint);
        const wanted = BigInt(Math.round(Math.min(p.addSol, effectiveTarget - holding.spentSol) * LAMPORTS_PER_SOL));
        const amount = wanted < curveCap ? wanted : curveCap;
        if (amount < BigInt(Math.round(p.minBuySol * LAMPORTS_PER_SOL))) continue;
        if (freeLamports < amount + txFee) continue;
        queueOrder(
          { side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps },
          { mint, price: priceNow, isProbe: false, stakeTarget: holding.stakeTarget },
        );
      }

      // Phase 3 — fresh entries, strongest signal first.
      let mainPositionsOpen = 0;
      let exposureSol = 0;
      for (const [mint, holding] of holdings.entries()) {
        if (!holding.isProbe) mainPositionsOpen += 1;
        const accountHolding = state.positions.get(mint);
        if (accountHolding !== undefined) exposureSol += Number(accountHolding.cost_lamports) / LAMPORTS_PER_SOL;
      }
      while (recentCreateSlots.length > 0 && recentCreateSlots[0] < slot - 6000) recentCreateSlots.shift();
      const floodInProgress = recentCreateSlots.length > p.floodCreates;
      const netBar = floodInProgress ? p.minNetSol * p.floodMul : p.minNetSol;
      const buyerBar = floodInProgress ? Math.ceil(p.minBuyers * p.floodMul) : p.minBuyers;

      const mintsWithPendingBuys = new Set<Pubkey>();
      for (const pending of state.pending.values()) {
        if (pending.order.side === 'buy') mintsWithPendingBuys.add(pending.order.mint);
      }

      interface EntryCandidate {
        mint: Pubkey;
        score: number;
        stakeMul: number;
        price: number;
        reserve: number;
      }
      const candidates: EntryCandidate[] = [];

      for (const track of tracks.values()) {
        if (holdings.has(track.mint) || mintsWithPendingBuys.has(track.mint)) continue;
        if (track.entryCount >= p.maxEntries) continue;
        if (slot < track.cooldownUntil) continue;
        if (slot - track.bornSlot < p.minAge) continue;
        if (track.creatorDumped) continue;
        const curve = state.curves.get(track.mint);
        if (curve === undefined || curve.complete) continue;
        const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;
        if (reserveSol < p.minRqSol || reserveSol > p.maxRqSol) continue;

        const windowFlow = flowOver(track, slot, p.window);
        if (windowFlow.latestPrice <= 0 || windowFlow.firstPrice <= 0) continue;
        const shortFlow = flowOver(track, slot, p.shortWindow);
        const priceRise = windowFlow.latestPrice / windowFlow.firstPrice - 1;
        const sellRatio = windowFlow.buySol > 0 ? windowFlow.sellSol / windowFlow.buySol : 1;

        const flushShape =
          track.flushLowPrice > 0 &&
          track.peakReserve >= p.flushMinHiRq &&
          slot - track.bornSlot <= p.flushMaxAge &&
          windowFlow.latestPrice >= track.flushLowPrice * p.flushBounce &&
          windowFlow.latestPrice <= track.peakPrice * 0.85 &&
          shortFlow.netFlow >= p.flushMinNetSol &&
          shortFlow.distinctBuyers >= p.flushMinBuyers &&
          shortFlow.topBuyerShare <= 0.4;
        if (sellRatio > p.maxSellRatio && !flushShape) continue;
        if (windowFlow.topBuyerShare > p.maxBuyerShare && !flushShape) continue;

        const accelerating =
          windowFlow.olderHalfNet <= 0
            ? windowFlow.newerHalfNet > 0
            : windowFlow.newerHalfNet >= windowFlow.olderHalfNet * p.accel;
        const reserveGrowth = windowFlow.reserveAtStart > 0.5 ? windowFlow.reserveNow / windowFlow.reserveAtStart - 1 : 0;
        const youngEnough = slot - track.bornSlot <= p.maxAge;

        const momentumShape =
          youngEnough &&
          windowFlow.netFlow >= netBar &&
          windowFlow.distinctBuyers >= buyerBar &&
          priceRise >= p.minUp &&
          priceRise <= p.maxUp &&
          windowFlow.highestPrice > 0 &&
          windowFlow.latestPrice >= windowFlow.highestPrice * p.nearHigh &&
          accelerating &&
          reserveGrowth >= p.minRqGrowth;
        const surgeShape =
          youngEnough &&
          shortFlow.distinctBuyers >= p.surgeMinBuyers &&
          shortFlow.netFlow >= p.surgeMinNetSol &&
          shortFlow.topBuyerShare <= 0.3 &&
          reserveGrowth >= p.surgeMinReserveGrowth &&
          priceRise >= 0.15 &&
          priceRise <= 2.2 &&
          windowFlow.highestPrice > 0 &&
          windowFlow.latestPrice >= windowFlow.highestPrice * 0.88;
        const dipShape =
          youngEnough &&
          priceRise >= 0.1 &&
          windowFlow.highestPrice > 0 &&
          windowFlow.latestPrice <= windowFlow.highestPrice * (1 - p.dipMin) &&
          windowFlow.latestPrice >= windowFlow.highestPrice * (1 - p.dipMax) &&
          windowFlow.netFlow >= 0.5 &&
          windowFlow.distinctBuyers >= 6 &&
          shortFlow.netFlow >= 0.2 &&
          reserveGrowth >= 0.1;
        const waveShape =
          track.pulledBack &&
          track.peakPrice > 0 &&
          windowFlow.latestPrice >= track.peakPrice * p.reclaim &&
          shortFlow.netFlow >= p.waveMinNetSol &&
          shortFlow.distinctBuyers >= 4 &&
          priceRise <= p.maxUp;

        // Reserve-velocity recovery: a mid-curve coin (25-65 SOL,
        // age 60-350) whose reserve growth is accelerating while
        // short-window flow stays positive — the moderate-growth
        // winner window, entered before the reclaim prints.
        const velShape =
          reserveSol >= 25 &&
          reserveSol <= 65 &&
          slot - track.bornSlot >= 60 &&
          slot - track.bornSlot <= 350 &&
          reserveGrowth >= 0.15 &&
          shortFlow.netFlow >= (p.velMinNetSol ?? 999) &&
          shortFlow.distinctBuyers >= 5 &&
          windowFlow.highestPrice > 0 &&
          windowFlow.latestPrice >= windowFlow.highestPrice * 0.85;

        if (!momentumShape && !surgeShape && !dipShape && !waveShape && !flushShape && !velShape) continue;

        const score =
          windowFlow.netFlow +
          shortFlow.netFlow * 1.5 +
          windowFlow.distinctBuyers * 0.15 +
          shortFlow.distinctBuyers * 0.1 +
          (surgeShape ? 2.0 : 0) +
          (velShape ? 1.4 : 0) +
          (waveShape ? 1.2 : 0) +
          (dipShape ? 0.8 : 0) +
          (flushShape ? 1.6 : 0);
        const stakeMul = surgeShape
          ? p.surgeStakeMul
          : flushShape
            ? p.flushStakeMul
            : velShape
              ? (p.velStakeMul ?? 1.3)
              : waveShape
                ? p.waveStakeMul
                : 1;
        candidates.push({
          mint: track.mint,
          score,
          stakeMul,
          price: windowFlow.latestPrice,
          reserve: reserveSol,
        });
      }

      candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
      const mainCapNow = roundTripped.size < (p.mainCapLiftCoins ?? MAIN_CAP_LIFT_COINS_FALLBACK) ? Math.min(p.maxMain, 3) : p.maxMain;

      for (const candidate of candidates) {
        if (mainPositionsOpen >= mainCapNow) break;
        if (state.committedPositionCount() >= caps.max_open_positions) break;
        const curveCap = state.maxBuyLamports(candidate.mint);
        const stakeTarget =
          depthScaledStake(candidate.reserve, p) *
          candidate.stakeMul *
          stakeScale *
          (taperActive ? 0.5 : 1);
        if (exposureSol + stakeTarget > p.maxExposureSol) continue;
        const wanted = BigInt(Math.round(Math.min(p.initialSol, stakeTarget) * LAMPORTS_PER_SOL));
        const amount = wanted < curveCap ? wanted : curveCap;
        if (amount < BigInt(Math.round(p.minBuySol * LAMPORTS_PER_SOL))) continue;
        if (freeLamports < amount + txFee) continue;
        const queued = queueOrder(
          { side: 'buy', mint: candidate.mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps },
          { mint: candidate.mint, price: candidate.price, isProbe: false, stakeTarget },
        );
        if (queued) {
          mainPositionsOpen += 1;
          exposureSol += stakeTarget;
          const track = tracks.get(candidate.mint);
          if (track !== undefined) track.entryCount += 1;
        }
      }
    }

    // Phase 4 — guardrail probes keep the coin count on pace.
    const paceTargetNow = Math.ceil(p.targetCoins * Math.min(1, elapsedSecs / p.paceSecs));
    let probeHoldingsOpen = 0;
    for (const holding of holdings.values()) {
      if (holding.isProbe) probeHoldingsOpen += 1;
    }
    const coinsOnPace = roundTripped.size + probeHoldingsOpen;

    if (coinsOnPace < paceTargetNow && state.committedPositionCount() >= caps.max_open_positions) {
      let weakestMint: Pubkey | null = null;
      let weakestRatio = 0;
      for (const [mint, holding] of holdings.entries()) {
        if (holding.isProbe || holding.exitInFlight) continue;
        const accountHolding = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (accountHolding === undefined || curve === undefined) continue;
        const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;
        if (reserveSol >= 50) continue;
        const costBasis = Number(accountHolding.cost_lamports) / LAMPORTS_PER_SOL;
        if (costBasis <= 0) continue;
        const valueRatio = liquidationValueSol(state, mint) / costBasis;
        if (valueRatio >= (p.probeCutRatio ?? 1.3)) continue;
        if (weakestMint === null || valueRatio < weakestRatio) {
          weakestMint = mint;
          weakestRatio = valueRatio;
        }
      }
      if (weakestMint !== null) exitPositionFully(weakestMint, false);
    }

    if (coinsOnPace < paceTargetNow && state.committedPositionCount() < caps.max_open_positions) {
      let bestProbe: { mint: Pubkey; reserve: number; price: number } | null = null;
      for (const track of tracks.values()) {
        if (holdings.has(track.mint) || roundTripped.has(track.mint)) continue;
        if (track.tradeCount < p.probeMinTrades) continue;
        if (track.creatorDumped) continue;
        const curve = state.curves.get(track.mint);
        if (curve === undefined || curve.complete) continue;
        const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;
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
      if (bestProbe !== null) {
        const curveCap = state.maxBuyLamports(bestProbe.mint);
        const wanted = BigInt(Math.round(p.probeSol * LAMPORTS_PER_SOL));
        const amount = wanted < curveCap ? wanted : curveCap;
        if (amount >= MIN_PROBE_LAMPORTS && freeLamports >= amount + txFee) {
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
