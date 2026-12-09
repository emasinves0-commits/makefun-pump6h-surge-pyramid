// Entrypoint for the Pump.fun 6H Paper Sprint entry
// "Cap-Table Surge Pyramid".
//
// The grader launches this file with `node /bot/main.ts`. The vendored
// shim in vendor/makefun-bot.ts owns the wire protocol: it performs
// the hello handshake, then hands each batch of chain events for one
// slot to the callback below and ships back whatever orders come out.
// Every trading decision lives in strategy.ts; this file only wires
// the strategy instance to the shim. It uses no Bun-only APIs, so the
// same file runs under Node 22 and Bun.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const surgeStrategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => surgeStrategy.onBatch(state, batch),
});
