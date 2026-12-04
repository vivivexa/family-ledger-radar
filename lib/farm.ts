// Farm economics and the 10-step farm plan for the Family Ledger radar.
//
// Every number a farm verdict rests on is computed here from the board row
// itself (implied value, TVL, chains, 7d change) and the scenario the reader
// picks. The dashboard recomputes the same figures live from the same inputs;
// the board's farm_steps are this module's default-scenario output.

export interface Scenario {
  /** Deposit in dollars. The default plan size is 0.02% of TVL, per row. */
  deposit: number;
  /** Share of the implied value assumed distributed to farmers (0..1). */
  dropShare: number;
  /** Farming horizon in weeks. */
  weeks: number;
}

export const DEFAULT_DROP_SHARE = 0.07;
export const DEFAULT_WEEKS = 12;
export const PLAN_SIZE_FRACTION = 0.0002; // 0.02% of TVL
export const TBILL_RATE = 0.04;
export const FARM_NET_PER_HOUR = 25;

/**
 * Gas price classes, dollars per transaction, by chain name. Cheap = L2s,
 * sidechains and major low-fee L1s; Ethereum is the expensive class; the
 * mid class holds Bitcoin/privacy/storage chains and newer L1s whose fees
 * are higher or less established.
 */
const CHEAP_CHAINS = new Set([
  'Arbitrum', 'Base', 'Optimism', 'Polygon', 'Binance', 'Tron', 'Solana',
  'Avalanche', 'Linea', 'Scroll', 'zkSync Era', 'Mantle', 'Blast',
  'Starknet', 'Hyperliquid L1', 'Monad', 'Sonic', 'Sui', 'Aptos', 'TON',
  'Near', 'Sei', 'Plasma', 'Berachain', 'xDai', 'Fantom', 'Celo', 'Cronos',
  'Kava', 'X Layer', 'Unichain', 'Katana', 'Flare', 'Bittensor',
  'Robinhood Chain', 'Arc', 'Ink', 'CORE', 'Babylon Genesis', 'Stellar',
  'Ripple', 'Doge', 'Litecoin', 'Cardano', 'Algorand', 'Flow', 'Hedera',
  'Manta', 'Mezo', 'BOB', 'BSquared', 'Bitlayer', 'Citrea', 'Corn', 'Goat',
  'Hemi', 'ApeChain', 'Etherlink', 'Fluent', 'Fraxtal', 'Lisk', 'MegaETH',
  'MetalL2', 'Metis', 'Mode', 'Morph', 'Op_Bnb', 'Polygon zkEVM', 'RISE',
  'Reya Network', 'Soneium', 'Sophon', 'Swellchain', 'Taiko', 'World Chain',
  'Zircuit', 'zkLink', 'TAC', 'Astar', 'Klaytn', 'Moonbeam', 'Evmos',
  'Telos', 'ThunderCore', 'Pulse', 'Ronin', 'ZetaChain', 'Saga', 'Nibiru',
  'Noble', 'Peaq', 'XION', 'Story', 'Proton', 'Pharos', 'Plume',
  'Plume Mainnet', 'Tempo', 'Stable', 'XRPL EVM', 'Bittensor EVM',
]);

export function gasForChain(chain: string): number {
  if (chain === 'Ethereum') return 6.0;
  if (CHEAP_CHAINS.has(chain)) return 0.35;
  return 1.2;
}

/**
 * The chain a farmer would use: the cheapest-gas chain the protocol lists,
 * ties broken by the snapshot's own chain order.
 */
export function farmChain(chains: string[]): { chain: string; gas: number } {
  let best = chains[0] ?? 'Ethereum';
  let bestGas = gasForChain(best);
  for (const c of chains) {
    const g = gasForChain(c);
    if (g < bestGas) {
      best = c;
      bestGas = g;
    }
  }
  return { chain: best, gas: bestGas };
}

/** Transactions per plan step. Setup block 2, core block 3, cadence 1/week, claim 1. */
export function stepTxs(weeks: number): number[] {
  return [1, 0, 1, 0, 2, 1, weeks, 0, 0, 1];
}

/** Hands-on minutes per plan step. Cadence and watch run 5 minutes a week.
 * Verify carries 15 minutes (contract matching, exact approvals) and the
 * funding step 5, so the total stays 100 + 10×weeks minutes. */
export function stepMinutes(weeks: number): number[] {
  return [20, 15, 5, 10, 15, 10, 5 * weeks, 5 * weeks, 10, 15];
}

/**
 * The protocol's second deployment for the deepen step: the cheapest-gas
 * listed chain other than the farm chain (ties by snapshot order), or null
 * when the protocol lists a single chain.
 */
export function secondChain(chains: string[], primary: string): string | null {
  let best: string | null = null;
  let bestGas = Infinity;
  for (const c of chains) {
    if (c === primary) continue;
    const g = gasForChain(c);
    if (g < bestGas) {
      best = c;
      bestGas = g;
    }
  }
  return best;
}

export function totalTxs(weeks: number): number {
  return stepTxs(weeks).reduce((a, b) => a + b, 0);
}

export function handsOnHours(weeks: number): number {
  return stepMinutes(weeks).reduce((a, b) => a + b, 0) / 60;
}

export function defaultDeposit(tvl: number): number {
  return Math.max(1, Math.round(tvl * PLAN_SIZE_FRACTION));
}

export interface FarmResult {
  deposit: number;
  drop: number;
  fees: number;
  net: number;
  benchmark: number;
  hours: number;
  netPerHour: number;
  verdict: 'FARM' | 'MARGINAL' | 'SKIP';
}

export function farmEconomics(implied: number, tvl: number, gas: number, sc: Scenario): FarmResult {
  const drop = implied * sc.dropShare * (sc.deposit / (tvl + sc.deposit));
  const fees = totalTxs(sc.weeks) * gas;
  const net = drop - fees;
  const benchmark = TBILL_RATE * sc.deposit * (sc.weeks / 52);
  const hours = handsOnHours(sc.weeks);
  const netPerHour = net / hours;
  const verdict = net > benchmark && netPerHour >= FARM_NET_PER_HOUR ? 'FARM' : net > 0 ? 'MARGINAL' : 'SKIP';
  return { deposit: sc.deposit, drop, fees, net, benchmark, hours, netPerHour, verdict };
}

/** Net at each (drop share, deposit) pair, for the sensitivity grid. */
export function sensitivity(implied: number, tvl: number, gas: number, weeks: number): number[][] {
  const shares = [0.035, 0.07, 0.14];
  const deposits = [1000, 3000, 10000, 30000];
  return shares.map((s) => deposits.map((d) => farmEconomics(implied, tvl, gas, { deposit: d, dropShare: s, weeks }).net));
}

/** Drop share at which the modelled drop exactly covers fees. */
export function breakevenDropShare(implied: number, tvl: number, gas: number, sc: Scenario): number {
  const fees = totalTxs(sc.weeks) * gas;
  return (fees * (tvl + sc.deposit)) / (implied * sc.deposit);
}

/** Token odds at which the modelled drop exactly covers fees, value held fixed. */
export function breakevenOdds(value: number, tvl: number, gas: number, sc: Scenario): number {
  const fees = totalTxs(sc.weeks) * gas;
  return (fees * (tvl + sc.deposit)) / (value * sc.dropShare * sc.deposit);
}

/** Withdraw if a TVL print falls below this: TVL less the larger of 10% or the 7d move (capped 90%). */
export function exitThreshold(tvl: number, change7d: number | null): number {
  const move = Math.min(Math.abs((change7d ?? 0) / 100), 0.9);
  return tvl * (1 - Math.max(0.1, move));
}

// ------------------------------------------------------------------ formatting
// The dashboard carries the same three formatters; the agree-check holds the
// page's farm steps byte-equal to the board's at the default scenario.

export function fmtMoney(x: number): string {
  const neg = x < 0;
  const digits = String(Math.round(Math.abs(x)));
  let out = '';
  for (let i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += ',';
    out += digits[i];
  }
  return `${neg ? '-$' : '$'}${out}`;
}

export function fmtFee(x: number): string {
  return `$${x.toFixed(2)}`;
}

/** Compact money, 3 significant figures: $26.5M, $320M, $1.06B. */
export function fmtShort(x: number): string {
  const a = Math.abs(x);
  if (a < 1000) return fmtMoney(x);
  const [unit, suffix] = a >= 999.5e6 ? [1e9, 'B'] : a >= 999.5e3 ? [1e6, 'M'] : [1e3, 'k'];
  let t = (a / unit).toPrecision(3);
  if (t.includes('.')) t = t.replace(/0+$/, '').replace(/\.$/, '');
  return `${x < 0 ? '-$' : '$'}${t}${suffix}`;
}

// ------------------------------------------------------------------ farm plan

/**
 * Category-specific farm actions, written for this entry. Each category gets
 * its own core move (the mechanism a farmer actually performs there), a
 * deepen move for week one, and the risk check that gates entry. Core tails
 * follow CORE_FRAME; {name}, {chain}, {dep} and {note} are filled per row.
 */
export interface CategoryAction {
  core: string;
  deep: string;
  risk: string;
}

/** Shared opening of the core step; the category tail carries the mechanism. */
export const CORE_FRAME = 'Put {dep} to work on {name} ({chain}, {note}): ';

export const CATEGORY_ACTIONS: Record<string, CategoryAction> = {
  'Leveraged Farming': { core: 'loop: deposit, borrow, redeposit; under 2×', deep: 'Unwind one turn if borrow rate jumped', risk: 'Liquidation price must survive a 20% dip' },
  'Uncollateralized Lending': { core: 'lend into credit pool; shortest tenor', deep: 'Roll matured loans; skip longer tenors', risk: 'Check underwriting, default recovery' },
  'Risk Curators': { core: 'deposit in longest-lived curator vault', deep: 'Re-read allocations; exit riskier vaults', risk: 'Read allocations; risk rotates overnight' },
  Chain: { core: 'bridge in; swap + stake in native apps', deep: 'Use a second native app', risk: 'Check validators, bridge, sequencer' },
  'Staking Pool': { core: 'stake with a validator outside top five', deep: 'Claim, restake rewards; note unbonding clock', risk: 'Read lock-up, unbonding, slashing' },
  'Basis Trading': { core: 'cash-and-carry: spot long, perp short', deep: 'Roll perp leg before funding flips', risk: 'Check funding; negative funding hurts shorts' },
  Yield: { core: 'deposit in yield vault; trace yield source', deep: 'Harvest and redeposit yield', risk: 'Trace yield source; emissions yield = farm' },
  Dexs: { core: 'add liquidity, deepest pair, ±10% range', deep: 'Claim fees; re-centre range if drifted', risk: 'Check depth, impermanent loss at ±30%' },
  'Onchain Capital Allocator': { core: 'allocate into the flagship strategy vault', deep: 'Trim holdings past a third of vault', risk: 'Check holdings and exit speed' },
  RWA: { core: 'deposit in RWA vault; complete KYC', deep: 'Confirm redemption window, queue spot', risk: 'Read collateral, custodian, redemption' },
  Derivatives: { core: 'delta-neutral: spot long, equal perp short', deep: 'Rebalance delta; harvest funding', risk: 'Check margin, funding; legs liquidate' },
  'Liquidity Manager': { core: 'deposit in widest-range managed strategy', deep: 'Switch if rebalance fees ate yield', risk: 'Read range setting, rebalance costs' },
  Restaking: { core: 'restake with clean-record operators', deep: 'Review AVS list; redelegate if slashed', risk: 'Read slashing terms, withdrawal queues' },
  Lending: { core: 'supply collateral; borrow ≤50%, health factor >1.6', deep: 'Top up or repay to restore health factor >1.6', risk: 'Read liquidation thresholds and oracle' },
  CDP: { core: 'mint stablecoin at ≥170% collateral ratio', deep: 'Add collateral under 160%; do not mint more', risk: 'Check liquidation ratio, penalty' },
  'Anchor BTC': { core: 'mint anchored BTC; test a small redemption', deep: 'Redeem a slice, re-mint; prove exit', risk: 'Check BTC custody, redemption terms' },
  'Interest Rate Derivatives': { core: 'take a fixed-rate position, sized to view', deep: 'Roll if floating moved against fixed leg', risk: 'Check rate oracle, settlement terms' },
  'Decentralized BTC': { core: 'mint BTC token after checking its peg', deep: 'Redeem a little to BTC, re-mint', risk: 'Read mint/redeem and peg defence' },
  'Yield Aggregator': { core: 'deposit; read routed strategies first', deep: 'Exit strategies that added leverage', risk: 'Audit routed strategies, underlyings' },
  'Cross Chain Bridge': { core: 'bridge across and back; prove settlement', deep: 'Repeat a small round-trip', risk: 'Check validators, message verification' },
  'CDP Manager': { core: 'open a managed CDP, 170% target ratio', deep: 'Review keeper fees; widen buffer if spiked', risk: 'Check automation, keeper fees' },
  CeDeFi: { core: 'deposit after checking off-chain parts', deep: 'Withdraw a little to self-custody; redeposit', risk: 'Check off-chain parts and key holders' },
  'OTC Marketplace': { core: 'escrow-settled OTC order, never direct transfer', deep: 'Settle one small trade before sizing up', risk: 'Read settlement, counterparty terms' },
  Insurance: { core: 'buy cover for the riskiest position', deep: 'Re-check exclusions; renew before lapse', risk: 'Read exclusions, claims process' },
  'Dual-Token Stablecoin': { core: 'mint stablecoin; hold sister token only if paid', deep: 'Exit volatile leg first if peg wobbles', risk: 'Check both tokens, stabilisation design' },
  Farm: { core: 'stake in deepest reward-liquidity pool', deep: 'Harvest rewards; sell half', risk: 'Check emissions, vesting, liquidity' },
  Payments: { core: 'route payments to a second wallet you control', deep: 'Send second payment to a new address', risk: 'Check finality and chargebacks' },
  'Governance Incentives': { core: 'deposit in incentivised market; note end date', deep: 'Claim weekly; exit before end date', risk: 'Read incentive schedule and end date' },
  'Crypto Card Issuer': { core: 'fund card; one small purchase to activate', deep: 'Keep small rolling balance; spend monthly', risk: 'Check banking partner, card terms' },
  'Prediction Market': { core: 'take both sides, deepest market; sell early', deep: 'Close a week before resolution', risk: 'Read resolution rules, liquidity' },
  'Stablecoin Wrapper': { core: 'wrap after checking the unwrap spread', deep: 'Unwrap monthly; confirm par redemption', risk: 'Check backing and redemption spread' },
  Indexes: { core: 'buy index token; read basket first', deep: 'Watch rebalance dates, basket changes', risk: 'Read composition, rebalancing rules' },
  'Collateral Markets': { core: 'post collateral; borrow vs deepest type', deep: 'Top up before auctions start', risk: 'Check haircuts, auction design' },
  'Collateral Management': { core: 'deposit into the collateral vault, 170% target ratio', deep: 'Shift collateral mix to the most liquid asset if ratios slipped', risk: 'Read margin-call rules; managers can liquidate without asking' },
  'NFT Marketplace': { core: 'bid in the most liquid collection, bids below floor', deep: 'Cancel stale bids weekly; never chase a falling floor', risk: 'Check collection liquidity and fees; illiquid NFTs cannot be exited' },
  'Decentralized AI': { core: 'stake to the compute network; run one small inference job', deep: 'Keep the stake active weekly; idle capacity earns no points', risk: 'Check uptime rules and reward schedule; rewards favour always-on nodes' },
  'Token Locker': { core: 'lock for the shortest term that still earns points', deep: 'Extend only if rewards still beat liquid alternatives', risk: 'Read lock terms and exit penalties; locked funds cannot react' },
  Options: { core: 'sell covered calls on spot, strike +20%, monthly expiry', deep: 'Roll before the final week; never leave a short leg unmanaged', risk: 'Check settlement and margin; short options lose fast in vol spikes' },
  'AI Agents': { core: 'fund an agent wallet; one bounded task per week', deep: 'Review agent trades weekly; revoke unneeded permissions', risk: 'Check what the agent can sign; over-permissioned agents drain wallets' },
  Launchpad: { core: 'commit to the next launch after reading vesting and locks', deep: 'Claim at TGE; sell the unlocked share first', risk: 'Read vesting, locks, refund rules; allocations are illiquid by design' },
  Privacy: { core: 'shield funds; withdraw to a fresh address to test the pool', deep: 'Keep amounts round, timing irregular; patience is rewarded', risk: 'Check pool size and relayer fees; small anonymity sets protect no one' },
  DOR: { core: 'use its core market once after verifying the data feeds behind it', deep: 'Re-check feed accuracy against spot; exit if deviation persists', risk: 'Check feed sources and fallback rules; oracle-settled markets pay on the feed' },
};

export const ACTION_FALLBACK: CategoryAction = {
  core: 'use its core market once before sizing up',
  deep: 'Repeat the core action once; confirm balances',
  risk: 'Check contracts, admin keys and withdrawal terms',
};

/** Fill {name}/{chain}/{dep}/{note} placeholders in an action template. */
export function fillAction(template: string, ctx: PlanContext, dep: string, note: string): string {
  return template
    .replaceAll('{name}', ctx.name)
    .replaceAll('{chain}', ctx.chain)
    .replaceAll('{dep}', dep)
    .replaceAll('{note}', note);
}

export interface PlanContext {
  name: string;
  chain: string;
  secondChain: string | null;
  category: string | null;
  tvl: number;
  implied: number;
  gas: number;
  change7d: number | null;
}

export interface PlanStep {
  day: string;
  text: string;
  cost: number;
  txs: number;
  minutes: number;
}

/**
 * The 10-step farm plan at a scenario. Step text follows the board format:
 * "Day X · <concrete action>. Cost: $.. (N tx). Time: M min hands-on."
 */
export function farmPlan(ctx: PlanContext, sc: Scenario): PlanStep[] {
  const eco = farmEconomics(ctx.implied, ctx.tvl, ctx.gas, sc);
  const txs = stepTxs(sc.weeks);
  const mins = stepMinutes(sc.weeks);
  const endDay = 7 * sc.weeks;
  const exit = exitThreshold(ctx.tvl, ctx.change7d);
  const act = (ctx.category !== null && CATEGORY_ACTIONS[ctx.category]) || ACTION_FALLBACK;
  const catWord = ctx.category ?? 'No category';
  const dep = fmtMoney(sc.deposit);
  const planSizeNote = sc.deposit === defaultDeposit(ctx.tvl) ? `plan size 0.02% of its ${fmtShort(ctx.tvl)} TVL` : `against its ${fmtShort(ctx.tvl)} TVL`;
  const fill = (t: string): string => fillAction(t, ctx, dep, planSizeNote);
  const mirror = ctx.secondChain !== null
    ? `use this tx to mirror a small slice on ${ctx.secondChain}, so both deployments record activity`
    : `no second deployment: use this tx to park the receipt token in the deepest LP`;
  const actions: Array<[string, string]> = [
    ['0', `Set up a fresh ${ctx.name} wallet on ${ctx.chain} kept only for this farm; back up the seed phrase offline (paper or steel), never a screenshot; approve the deposit token`],
    ['0', `Verify ${ctx.name} still records no token; match its ${ctx.chain} contract addresses to the official docs; approve exact amounts only, never unlimited`],
    ['1', `Fund the wallet with ${dep} + gas on ${ctx.chain} for ${ctx.name}; leave a gas buffer for the claim`],
    ['1', `${fill(act.risk)}; size so a full loss stays survivable; write the exit trigger down first`],
    ['1', `${fill(CORE_FRAME + act.core)}; save each tx hash for the tax record`],
    ['7', `${fill(act.deep)}; keep total at ${dep}; ${mirror}`],
    [`7-${endDay}`, `Repeat the core ${catWord} action on ${ctx.name} (${ctx.chain}) weekly for ${sc.weeks} weeks to stay current; log each tx hash as you go`],
    [`7-${endDay}`, `Watch ${ctx.name} TVL weekly; withdraw below ${fmtMoney(exit)} on ${ctx.chain}; scan official channels for token news`],
    [`${endDay}`, `Record every ${ctx.name} tx hash, date, amount and gas paid for taxes; total fees (${fmtMoney(eco.fees)}) and drop (${fmtMoney(eco.drop)}) vs the ${fmtMoney(eco.benchmark)} T-bill benchmark`],
    [`${endDay}`, `Claim any ${ctx.name} airdrop on ${ctx.chain} only via the official domain in its docs; save the claim tx hash and value for taxes; sell or hold per plan. Modelled net ${fmtMoney(eco.net)}`],
  ];
  return actions.map(([day, action], i) => {
    const cost = txs[i]! * ctx.gas;
    const txWord = txs[i] === 1 ? '1 tx' : `${txs[i]} tx`;
    return {
      day,
      text: `Day ${day} · ${action}. Cost: ${fmtFee(cost)} (${txWord}). Time: ${mins[i]} min hands-on.`,
      cost,
      txs: txs[i]!,
      minutes: mins[i]!,
    };
  });
}

export function farmSteps(ctx: PlanContext, sc: Scenario): string[] {
  return farmPlan(ctx, sc).map((s) => s.text);
}
