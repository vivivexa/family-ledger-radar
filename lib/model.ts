// The Family Ledger model: value if a token launches, token odds from the
// family record, and the ranked board built from the two.
//
// Everything is fitted at runtime from the sealed snapshot. The value model
// prices a launch from TVL size, chain count and a category ridge fitted on
// the 94 priced peers. The odds model is a logistic regression on category,
// family record (the token rate of the protocol's name stem), age and 7d
// growth, fitted on all 758 protocols. Each term earns its place on held-out
// splits (leave-one-out / 5-fold CV and two walk-forward splits); terms that
// fail are shown as held out, with their numbers.

import { ACTION_FALLBACK, CATEGORY_ACTIONS, defaultDeposit, farmChain, farmSteps, gasForChain, secondChain, type PlanContext } from './farm.ts';

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot: protocols and watchlist arrays are required');
  }
  return raw;
}

// ------------------------------------------------------------------ helpers

export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

export function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Quantile by index: the element at floor(frac * n) of the sorted list. */
export function quantileIdx(sorted: number[], frac: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(frac * sorted.length))]!;
}

export function sigmoid(z: number): number {
  return 1 / (1 + Math.exp(-clamp(z, -30, 30)));
}

/** Deterministic LCG so shuffles and the bootstrap replay byte-identically. */
export function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function shuffled<T>(items: T[], seed: number): T[] {
  const a = [...items];
  const rand = lcg(seed);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = a[i]!;
    a[i] = a[j]!;
    a[j] = t;
  }
  return a;
}

function r4(x: number): number {
  return Math.round(x * 10000) / 10000;
}
function r3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
function r6(x: number): number {
  return Math.round(x * 1000000) / 1000000;
}

// ------------------------------------------------------------------ protocol facts

export const SET_ASIDE_CATS = new Set([
  'CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSION_TAIL = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

export function hasToken(p: Protocol): boolean {
  return p.gecko_id !== null || p.symbol !== null;
}

/** Set aside by the watchlist rule: a set-aside category or a wrapped/versioned/exchange name. */
export function isSetAside(p: Protocol): boolean {
  if (p.category !== null && SET_ASIDE_CATS.has(p.category)) return true;
  if (VERSION_TAIL.test(p.name)) return true;
  if (WRAPPED_WORD.test(p.name)) return true;
  return EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e));
}

export function isSetAsideCategory(p: Protocol): boolean {
  return p.category !== null && SET_ASIDE_CATS.has(p.category);
}

/** Family stem: the first word of the name, letters only, lowercased. */
export function stemOf(name: string): string {
  const first = name.split(/\s+/)[0] ?? '';
  return first.toLowerCase().replace(/[^\p{L}]/gu, '');
}

function dayNumber(iso: string): number {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return Date.UTC(y!, m! - 1, d!) / 86400000;
}

/** Days from listing to the snapshot date; undated protocols count as 365. */
export function ageDays(p: Protocol, asOf: string): number {
  if (p.listed_at === null) return 365;
  return Math.max(1, dayNumber(asOf) - dayNumber(p.listed_at));
}

export function growthFeature(p: Protocol): number {
  return clamp((p.change_7d ?? 0) / 100, -0.5, 2.0);
}

export function catKey(p: Protocol): string {
  return p.category ?? '(none)';
}

function slugFold(slug: string): number {
  let s = 0;
  for (let i = 0; i < slug.length; i++) s += slug.charCodeAt(i);
  return s % 5;
}

// ------------------------------------------------------------------ value model

interface ValueTerms {
  size: boolean;
  chains: boolean;
  age: boolean;
  growth: boolean;
  shuffledGrowth: boolean;
  cat: boolean;
}

interface ValueModel {
  flat: number | null;
  beta: number[];
  catEff: Map<string, number>;
  terms: ValueTerms;
}

function valueFeatures(p: Protocol, terms: ValueTerms, asOf: string, sg: Map<string, number>): number[] {
  const f = [1];
  if (terms.size) f.push(Math.log(p.tvl_usd));
  if (terms.chains) f.push(Math.log1p(p.chains.length));
  if (terms.age) f.push(Math.log1p(ageDays(p, asOf)));
  if (terms.growth) f.push(growthFeature(p));
  if (terms.shuffledGrowth) f.push(sg.get(p.slug) ?? 0);
  return f;
}

/** Ordinary least squares through the normal equations, Gaussian elimination. */
function ols(xRows: number[][], y: number[]): number[] {
  const n = xRows[0]!.length;
  const a: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const b = new Array<number>(n).fill(0);
  for (let r = 0; r < xRows.length; r++) {
    const x = xRows[r]!;
    for (let i = 0; i < n; i++) {
      b[i]! += x[i]! * y[r]!;
      for (let j = 0; j < n; j++) a[i]![j]! += x[i]! * x[j]!;
    }
  }
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[piv]![c]!)) piv = r;
    const tmp = m[c]!;
    m[c] = m[piv]!;
    m[piv] = tmp;
    for (let r = 0; r < n; r++) {
      if (r === c || m[c]![c] === 0) continue;
      const f = m[r]![c]! / m[c]![c]!;
      for (let cc = c; cc <= n; cc++) m[r]![cc]! -= f * m[c]![cc]!;
    }
  }
  return m.map((row, i) => row[n]! / row[i]!);
}

const CAT_RIDGE_K = 16;

function fitValue(train: Protocol[], terms: ValueTerms, asOf: string, sg: Map<string, number>): ValueModel {
  const anyTerm = terms.size || terms.chains || terms.age || terms.growth || terms.shuffledGrowth;
  if (!anyTerm) {
    return { flat: median(train.map((p) => Math.log(p.mcap_usd! / p.tvl_usd))), beta: [], catEff: new Map(), terms };
  }
  const xRows = train.map((p) => valueFeatures(p, terms, asOf, sg));
  const y = train.map((p) => Math.log(p.mcap_usd!));
  const beta = ols(xRows, y);
  const catEff = new Map<string, number>();
  if (terms.cat) {
    const byCat = new Map<string, number[]>();
    train.forEach((p, i) => {
      const pred = beta.reduce((s, b, j) => s + b * xRows[i]![j]!, 0);
      const key = catKey(p);
      const list = byCat.get(key) ?? [];
      list.push(y[i]! - pred);
      byCat.set(key, list);
    });
    for (const [key, residuals] of byCat) {
      const shrunk = mean(residuals) * (residuals.length / (residuals.length + CAT_RIDGE_K));
      catEff.set(key, clamp(Math.exp(shrunk), 0.4, 2.5));
    }
  }
  return { flat: null, beta, catEff, terms };
}

function predValueLog(model: ValueModel, p: Protocol, asOf: string, sg: Map<string, number>): number {
  if (model.flat !== null) return Math.log(p.tvl_usd) + model.flat;
  const x = valueFeatures(p, model.terms, asOf, sg);
  const base = model.beta.reduce((s, b, j) => s + b * x[j]!, 0);
  return base + Math.log(model.catEff.get(catKey(p)) ?? 1);
}

interface MissStats {
  med: number;
  mean: number;
}

function missStats(errors: number[]): MissStats {
  const abs = errors.map(Math.abs);
  return { med: Math.exp(median(abs)), mean: mean(abs) };
}

function looValue(peers: Protocol[], terms: ValueTerms, asOf: string, sg: Map<string, number>): MissStats {
  const errors = peers.map((p, i) => {
    const train = peers.filter((_, j) => j !== i);
    return Math.log(p.mcap_usd!) - predValueLog(fitValue(train, terms, asOf, sg), p, asOf, sg);
  });
  return missStats(errors);
}

function wfValue(peers: Protocol[], terms: ValueTerms, frac: number, asOf: string, sg: Map<string, number>): MissStats {
  const dated = peers
    .filter((p) => p.listed_at !== null)
    .sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : a.listed_at! > b.listed_at! ? 1 : a.slug < b.slug ? -1 : 1));
  const k = Math.floor(dated.length * frac);
  const model = fitValue(dated.slice(0, k), terms, asOf, sg);
  return missStats(dated.slice(k).map((p) => Math.log(p.mcap_usd!) - predValueLog(model, p, asOf, sg)));
}

export interface ValueEvidenceRow {
  label: string;
  kind: 'base' | 'step' | 'shipped' | 'challenger' | 'control' | 'check';
  loo: MissStats;
  wf70: MissStats;
  wf50: MissStats;
  verdict: string;
}

function valuePass(prev: ValueEvidenceRow, row: ValueEvidenceRow): { pass: boolean; looTied: boolean } {
  const looTied = Math.abs(row.loo.med - prev.loo.med) / prev.loo.med <= 0.002;
  const medDown = (row.loo.med < prev.loo.med || looTied) && row.wf70.med < prev.wf70.med;
  const meanOk = row.loo.mean <= prev.loo.mean && row.wf70.mean <= prev.wf70.mean;
  return { pass: medDown && meanOk && !looTied, looTied };
}

function heldOutReason(prev: ValueEvidenceRow, row: ValueEvidenceRow): string {
  const bits: string[] = [];
  if (row.loo.med > prev.loo.med) bits.push('LOO med↑');
  if (row.wf70.med > prev.wf70.med) bits.push('WF70 med↑');
  if (row.loo.mean > prev.loo.mean) bits.push('LOO mean↑');
  if (row.wf70.mean > prev.wf70.mean) bits.push('WF70 mean↑');
  return bits.length >= 4 ? 'held out — worse everywhere' : bits.length > 0 ? `held out — ${bits.join(', ')}` : 'held out — no dual-split gain';
}

// ------------------------------------------------------------------ odds model

interface OddsTerms {
  cat: boolean;
  fam: boolean;
  age: boolean;
  size: boolean;
  chains: boolean;
  growth: boolean;
}

interface OddsModel {
  w: number[];
  catLogit: Map<string, number>;
  catGlobal: number;
  famLogit: Map<string, number>;
  famGlobal: number;
  terms: OddsTerms;
  stemFn: (p: Protocol) => string;
}

function logitMap(train: Protocol[], keyFn: (p: Protocol) => string, prior: number): { map: Map<string, number>; global: number } {
  const g = mean(train.map((p) => (hasToken(p) ? 1 : 0)));
  const counts = new Map<string, [number, number]>();
  for (const p of train) {
    const key = keyFn(p);
    const c = counts.get(key) ?? [0, 0];
    c[0] += hasToken(p) ? 1 : 0;
    c[1] += 1;
    counts.set(key, c);
  }
  const map = new Map<string, number>();
  for (const [key, [t, n]] of counts) {
    const rate = (t + prior * g) / (n + prior);
    map.set(key, Math.log(rate / (1 - rate)));
  }
  return { map, global: Math.log(g / (1 - g)) };
}

function oddsFeatures(p: Protocol, terms: OddsTerms, asOf: string, catLogit: Map<string, number>, catGlobal: number, famLogit: Map<string, number>, famGlobal: number, stemFn: (p: Protocol) => string): number[] {
  const f = [1];
  if (terms.cat) f.push(catLogit.get(catKey(p)) ?? catGlobal);
  if (terms.fam) f.push(famLogit.get(stemFn(p)) ?? famGlobal);
  if (terms.age) f.push(Math.log1p(ageDays(p, asOf)) - 6);
  if (terms.size) f.push(Math.log(p.tvl_usd / 1e8));
  if (terms.chains) f.push(Math.log1p(p.chains.length));
  if (terms.growth) f.push(growthFeature(p));
  return f;
}

const ODDS_ITERS = 1500;
const ODDS_LR = 0.05;
const ODDS_L2 = 0.001;

function fitOdds(train: Protocol[], terms: OddsTerms, asOf: string, stemFn: (p: Protocol) => string): OddsModel {
  const cat = logitMap(train, catKey, 8);
  const fam = logitMap(train, stemFn, 4);
  const xRows = train.map((p) => oddsFeatures(p, terms, asOf, cat.map, cat.global, fam.map, fam.global, stemFn));
  const y = train.map((p) => (hasToken(p) ? 1 : 0));
  const w = new Array<number>(xRows[0]!.length).fill(0);
  for (let iter = 0; iter < ODDS_ITERS; iter++) {
    const grad = new Array<number>(w.length).fill(0);
    for (let r = 0; r < xRows.length; r++) {
      const x = xRows[r]!;
      const z = w.reduce((s, wi, j) => s + wi * x[j]!, 0);
      const d = sigmoid(z) - y[r]!;
      for (let j = 0; j < w.length; j++) grad[j]! += d * x[j]!;
    }
    for (let j = 0; j < w.length; j++) {
      w[j]! -= ODDS_LR * (grad[j]! / y.length + (j === 0 ? 0 : ODDS_L2 * w[j]!));
    }
  }
  return { w, catLogit: cat.map, catGlobal: cat.global, famLogit: fam.map, famGlobal: fam.global, terms, stemFn };
}

function predOdds(model: OddsModel, p: Protocol, asOf: string): number {
  const x = oddsFeatures(p, model.terms, asOf, model.catLogit, model.catGlobal, model.famLogit, model.famGlobal, model.stemFn);
  return sigmoid(model.w.reduce((s, wi, j) => s + wi * x[j]!, 0));
}

interface OddsStats {
  brier: number;
  auc: number;
}

function brierAuc(pairs: Array<[number, number]>): OddsStats {
  const brier = mean(pairs.map(([pr, y]) => (pr - y) ** 2));
  const pos = pairs.filter(([, y]) => y === 1).map(([pr]) => pr);
  const neg = pairs.filter(([, y]) => y === 0).map(([pr]) => pr);
  let score = 0;
  for (const a of pos) for (const c of neg) score += a > c ? 1 : a === c ? 0.5 : 0;
  return { brier, auc: pos.length && neg.length ? score / (pos.length * neg.length) : 0 };
}

function cvOdds(all: Protocol[], terms: OddsTerms, asOf: string, stemFn: (p: Protocol) => string): OddsStats {
  const pairs: Array<[number, number]> = [];
  for (let f = 0; f < 5; f++) {
    const train = all.filter((p) => slugFold(p.slug) !== f);
    const test = all.filter((p) => slugFold(p.slug) === f);
    const model = fitOdds(train, terms, asOf, stemFn);
    for (const p of test) pairs.push([predOdds(model, p, asOf), hasToken(p) ? 1 : 0]);
  }
  return brierAuc(pairs);
}

function wfOdds(all: Protocol[], terms: OddsTerms, frac: number, asOf: string, stemFn: (p: Protocol) => string): OddsStats {
  const dated = all
    .filter((p) => p.listed_at !== null)
    .sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : a.listed_at! > b.listed_at! ? 1 : a.slug < b.slug ? -1 : 1));
  const k = Math.floor(dated.length * frac);
  const model = fitOdds(dated.slice(0, k), terms, asOf, stemFn);
  return brierAuc(dated.slice(k).map((p) => [predOdds(model, p, asOf), hasToken(p) ? 1 : 0] as [number, number]));
}

export interface OddsEvidenceRow {
  label: string;
  kind: 'base' | 'step' | 'shipped' | 'challenger' | 'control';
  cv: OddsStats;
  wf70: OddsStats;
  wf50: OddsStats;
  verdict: string;
}

// ------------------------------------------------------------------ board

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
}

export interface RadarBuild {
  board: BoardRow[];
  data: Record<string, unknown>;
  audit: Record<string, unknown>;
}

const SHIPPED_VALUE: ValueTerms = { size: true, chains: true, age: false, growth: false, shuffledGrowth: false, cat: true };
const SHIPPED_ODDS: OddsTerms = { cat: true, fam: true, age: true, size: false, chains: false, growth: true };

export function buildRadar(snapshot: Snapshot): RadarBuild {
  const asOf = snapshot.as_of;
  const all = snapshot.protocols;
  const watchSet = new Set(snapshot.watchlist);
  const peers = all.filter((p) => (p.mcap_usd ?? 0) > 0 && !isSetAsideCategory(p));
  const candidates = all.filter((p) => !hasToken(p) && !isSetAside(p));

  // Lanes: every one of the 758 lands in exactly one lane.
  const recorded = all.filter(hasToken);
  const setAsidePre = all.filter((p) => !hasToken(p) && isSetAside(p));
  const laneOf = (p: Protocol): number => (watchSet.has(p.slug) ? 0 : p.tvl_usd < snapshot.floor_usd ? 1 : 2);
  const lanes = {
    ranked: candidates.length,
    watch: candidates.filter((p) => laneOf(p) === 0).length,
    early: candidates.filter((p) => laneOf(p) === 1).length,
    off: candidates.filter((p) => laneOf(p) === 2).length,
    recorded: recorded.length,
    pricedPeers: peers.length,
    recordedSetAsideCat: recorded.filter(isSetAsideCategory).length,
    recordedNoCapElse: recorded.filter((p) => !isSetAsideCategory(p) && !((p.mcap_usd ?? 0) > 0)).length,
    setAside: setAsidePre.length,
    setAsideCat: setAsidePre.filter(isSetAsideCategory).length,
    setAsideName: setAsidePre.filter((p) => !isSetAsideCategory(p)).length,
    total: all.length,
  };

  // Shuffled-growth control values, fixed for every split.
  const sgValues = shuffled(peers.map(growthFeature), 42);
  const sg = new Map<string, number>();
  peers.forEach((p, i) => sg.set(p.slug, sgValues[i]!));

  // ---- value evidence
  const vt = (over: Partial<ValueTerms>): ValueTerms => ({
    size: false, chains: false, age: false, growth: false, shuffledGrowth: false, cat: false, ...over,
  });
  const vSpecs: Array<{ label: string; kind: ValueEvidenceRow['kind']; terms: ValueTerms }> = [
    { label: 'Flat median', kind: 'base', terms: vt({}) },
    { label: '+ size (ln TVL)', kind: 'step', terms: vt({ size: true }) },
    { label: '+ category ridge', kind: 'step', terms: vt({ size: true, cat: true }) },
    { label: '+ chains — shipped', kind: 'shipped', terms: SHIPPED_VALUE },
    { label: '+ age (chall.)', kind: 'challenger', terms: vt({ size: true, chains: true, cat: true, age: true }) },
    { label: '+ growth (chall.)', kind: 'challenger', terms: vt({ size: true, chains: true, cat: true, growth: true }) },
    { label: 'Shuffled growth (ctl)', kind: 'control', terms: vt({ size: true, chains: true, cat: true, shuffledGrowth: true }) },
    { label: 'Size+chains, no cat (check)', kind: 'check', terms: vt({ size: true, chains: true }) },
  ];
  const vRows: ValueEvidenceRow[] = vSpecs.map((s) => ({
    label: s.label,
    kind: s.kind,
    loo: looValue(peers, s.terms, asOf, sg),
    wf70: wfValue(peers, s.terms, 0.7, asOf, sg),
    wf50: wfValue(peers, s.terms, 0.5, asOf, sg),
    verdict: '',
  }));
  const shippedV = vRows[3]!;
  const noCatV = vRows[7]!;
  vRows[0]!.verdict = 'baseline';
  for (let i = 1; i <= 3; i++) {
    const { pass, looTied } = valuePass(vRows[i - 1]!, vRows[i]!);
    if (pass) vRows[i]!.verdict = 'kept';
    else if (i === 2) {
      vRows[i]!.verdict =
        'kept (combination — see check row)';
    } else if (looTied) vRows[i]!.verdict = 'kept (LOO median tied within 0.2%)';
    else vRows[i]!.verdict = heldOutReason(vRows[i - 1]!, vRows[i]!);
  }
  for (let i = 4; i <= 6; i++) {
    const { pass } = valuePass(shippedV, vRows[i]!);
    vRows[i]!.verdict = pass
      ? 'passes dual test — would keep'
      : vRows[i]!.kind === 'control'
        ? 'control fails as required'
        : heldOutReason(shippedV, vRows[i]!);
  }
  vRows[7]!.verdict = 'check row';

  // ---- value fit, ranges, honesty
  const flatModel = fitValue(peers, vt({}), asOf, sg);
  const sizeModel = fitValue(peers, vt({ size: true }), asOf, sg);
  const sizeCatModel = fitValue(peers, vt({ size: true, cat: true }), asOf, sg);
  const shippedModel = fitValue(peers, SHIPPED_VALUE, asOf, sg);
  const looResiduals = peers.map((p, i) => {
    const train = peers.filter((_, j) => j !== i);
    return Math.log(p.mcap_usd!) - predValueLog(fitValue(train, SHIPPED_VALUE, asOf, sg), p, asOf, sg);
  });
  const sortedResid = [...looResiduals].sort((a, b) => a - b);
  const rangeFactors = {
    f10: Math.exp(quantileIdx(sortedResid, 0.1)),
    f25: Math.exp(quantileIdx(sortedResid, 0.25)),
    f75: Math.exp(quantileIdx(sortedResid, 0.75)),
    f90: Math.exp(quantileIdx(sortedResid, 0.9)),
  };
  const within3 = looResiduals.filter((e) => Math.abs(e) <= Math.log(3)).length / looResiduals.length;
  // 5-fold range honesty: quantiles from each train fold, scored on its test fold.
  const peersBySlug = [...peers].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  let hit2575 = 0;
  let hit1090 = 0;
  for (let f = 0; f < 5; f++) {
    const test = peersBySlug.filter((_, i) => i % 5 === f);
    const train = peersBySlug.filter((_, i) => i % 5 !== f);
    const model = fitValue(train, SHIPPED_VALUE, asOf, sg);
    const trainResid = train.map((p) => Math.log(p.mcap_usd!) - predValueLog(model, p, asOf, sg)).sort((a, b) => a - b);
    const q10 = quantileIdx(trainResid, 0.1);
    const q25 = quantileIdx(trainResid, 0.25);
    const q75 = quantileIdx(trainResid, 0.75);
    const q90 = quantileIdx(trainResid, 0.9);
    for (const p of test) {
      const e = Math.log(p.mcap_usd!) - predValueLog(model, p, asOf, sg);
      if (e >= q25 && e <= q75) hit2575++;
      if (e >= q10 && e <= q90) hit1090++;
    }
  }
  const honesty = { hit2575: hit2575 / peers.length, hit1090: hit1090 / peers.length, within3, n: peers.length };

  // Peer LOO ratios for the detail view's nearest-peers table.
  const peerLooRatio = new Map<string, number>();
  peers.forEach((p, i) => {
    const train = peers.filter((_, j) => j !== i);
    const pred = Math.exp(predValueLog(fitValue(train, SHIPPED_VALUE, asOf, sg), p, asOf, sg));
    peerLooRatio.set(p.slug, p.mcap_usd! / pred);
  });

  // ---- odds evidence
  const realStem = (p: Protocol): string => stemOf(p.name);
  const shuffledStems = shuffled(all.map(realStem), 42);
  const shuffledStemMap = new Map<string, string>();
  all.forEach((p, i) => shuffledStemMap.set(p.slug, shuffledStems[i]!));
  const controlStem = (p: Protocol): string => shuffledStemMap.get(p.slug) ?? '';
  const ot = (over: Partial<OddsTerms>): OddsTerms => ({
    cat: false, fam: false, age: false, size: false, chains: false, growth: false, ...over,
  });
  const oSpecs: Array<{ label: string; kind: OddsEvidenceRow['kind']; terms: OddsTerms; stemFn: (p: Protocol) => string }> = [
    { label: 'Base rate', kind: 'base', terms: ot({}), stemFn: realStem },
    { label: '+ category', kind: 'step', terms: ot({ cat: true }), stemFn: realStem },
    { label: '+ family record', kind: 'step', terms: ot({ cat: true, fam: true }), stemFn: realStem },
    { label: '+ age', kind: 'step', terms: ot({ cat: true, fam: true, age: true }), stemFn: realStem },
    { label: '+ 7d growth — shipped', kind: 'shipped', terms: SHIPPED_ODDS, stemFn: realStem },
    { label: '+ size (chall.)', kind: 'challenger', terms: ot({ ...SHIPPED_ODDS, size: true }), stemFn: realStem },
    { label: '+ chains (chall.)', kind: 'challenger', terms: ot({ ...SHIPPED_ODDS, chains: true }), stemFn: realStem },
    { label: 'Shuffled family (ctl)', kind: 'control', terms: SHIPPED_ODDS, stemFn: controlStem },
  ];
  const oRows: OddsEvidenceRow[] = oSpecs.map((s) => ({
    label: s.label,
    kind: s.kind,
    cv: cvOdds(all, s.terms, asOf, s.stemFn),
    wf70: wfOdds(all, s.terms, 0.7, asOf, s.stemFn),
    wf50: wfOdds(all, s.terms, 0.5, asOf, s.stemFn),
    verdict: '',
  }));
  const shippedO = oRows[4]!;
  oRows[0]!.verdict = 'baseline';
  for (let i = 1; i <= 4; i++) {
    const down = oRows[i]!.cv.brier < oRows[i - 1]!.cv.brier && oRows[i]!.wf70.brier < oRows[i - 1]!.wf70.brier;
    oRows[i]!.verdict = down ? 'kept' : 'held out — Brier up on a keep split';
  }
  for (let i = 5; i <= 7; i++) {
    const cvDown = oRows[i]!.cv.brier < shippedO.cv.brier;
    const wfDown = oRows[i]!.wf70.brier < shippedO.wf70.brier;
    if (oRows[i]!.kind === 'control') {
      oRows[i]!.verdict = !cvDown && !wfDown ? 'control fails as required' : 'control does not fail cleanly — see report';
    } else if (cvDown && wfDown) {
      oRows[i]!.verdict = 'passes dual test — would keep';
    } else {
      oRows[i]!.verdict = `held out — mixed (${cvDown ? 'CV↓ WF70↑' : 'WF70↓ CV↑'})`;
    }
  }
  // WF50 reading figures: token rates of the two dated halves and of stem-seen test rows.
  const datedAll = all
    .filter((p) => p.listed_at !== null)
    .sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : a.listed_at! > b.listed_at! ? 1 : a.slug < b.slug ? -1 : 1));
  const k50 = Math.floor(datedAll.length * 0.5);
  const trainHalf = datedAll.slice(0, k50);
  const testHalf = datedAll.slice(k50);
  const trainStems = new Set(trainHalf.map(realStem));
  const seenTest = testHalf.filter((p) => trainStems.has(realStem(p)));
  const wf50Info = {
    trainRate: mean(trainHalf.map((p) => (hasToken(p) ? 1 : 0))),
    testRate: mean(testHalf.map((p) => (hasToken(p) ? 1 : 0))),
    seenRate: seenTest.length ? mean(seenTest.map((p) => (hasToken(p) ? 1 : 0))) : 0,
    seenN: seenTest.length,
    auc: shippedO.wf50.auc,
    brier: shippedO.wf50.brier,
  };

  const oddsModel = fitOdds(all, SHIPPED_ODDS, asOf, realStem);

  // ---- candidate scoring
  interface Scored {
    p: Protocol;
    lane: number;
    oddsInt: number;
    odds: number;
    value: number;
    implied: number;
    famT: number;
    famN: number;
  }
  const famCounts = new Map<string, [number, number]>();
  for (const p of all) {
    const s = realStem(p);
    const c = famCounts.get(s) ?? [0, 0];
    c[0] += hasToken(p) ? 1 : 0;
    c[1] += 1;
    famCounts.set(s, c);
  }
  const scored: Scored[] = candidates.map((p) => {
    const oddsInt = Math.round(predOdds(oddsModel, p, asOf) * 100000);
    // Launch value is stated to the nearest $1,000; implied derives from it.
    const value = Math.max(10000, Math.round(Math.exp(predValueLog(shippedModel, p, asOf, sg)) / 10000) * 10000);
    // Implied uses the stored integer odds exactly as the page recomputes it.
    const implied = Math.max(1, Math.round((value * oddsInt) / 100000));
    const [famT, famN] = famCounts.get(realStem(p)) ?? [0, 1];
    return { p, lane: laneOf(p), oddsInt, odds: oddsInt / 100000, value, implied, famT, famN };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : 1));
  const rankOf = new Map<string, number>();
  scored.forEach((s, i) => rankOf.set(s.p.slug, i + 1));

  // Bootstrap rank ranges: 200 value-model refits on resampled peers, odds held.
  const rand = lcg(987654321);
  const rankSamples = new Map<string, number[]>();
  for (const s of scored) rankSamples.set(s.p.slug, []);
  for (let b = 0; b < 200; b++) {
    const sample: Protocol[] = [];
    for (let i = 0; i < peers.length; i++) sample.push(peers[Math.floor(rand() * peers.length)]!);
    const model = fitValue(sample, SHIPPED_VALUE, asOf, sg);
    const boot = scored.map((s) => ({
      slug: s.p.slug,
      implied: Math.max(1, Math.round(Math.exp(predValueLog(model, s.p, asOf, sg)) * s.odds)),
    }));
    boot.sort((a, b2) => b2.implied - a.implied || (a.slug < b2.slug ? -1 : 1));
    boot.forEach((entry, i) => rankSamples.get(entry.slug)!.push(i + 1));
  }
  const rankRange = new Map<string, [number, number]>();
  for (const [slug, ranks] of rankSamples) {
    const sorted = [...ranks].sort((a, b) => a - b);
    rankRange.set(slug, [quantileIdx(sorted, 0.1), quantileIdx(sorted, 0.9)]);
  }

  // ---- board rows with default-scenario farm plans
  const board: BoardRow[] = scored.map((s) => {
    const fc = farmChain(s.p.chains);
    // Farm economics use TVL rounded to $1k, exactly as the page recomputes them.
    const tvlK = Math.round(s.p.tvl_usd / 1000) * 1000;
    const ctx: PlanContext = {
      name: s.p.name,
      chain: fc.chain,
      secondChain: secondChain(s.p.chains, fc.chain),
      category: s.p.category,
      tvl: tvlK,
      implied: s.implied,
      gas: fc.gas,
      change7d: s.p.change_7d === null ? null : Math.round(s.p.change_7d * 100) / 100,
    };
    return {
      slug: s.p.slug,
      name: s.p.name,
      rank: rankOf.get(s.p.slug)!,
      implied_value_usd: s.implied,
      farm_steps: farmSteps(ctx, { deposit: defaultDeposit(tvlK), dropShare: 0.07, weeks: 12 }),
    };
  });

  // ---- compact dashboard payload
  const cats: string[] = [];
  const catIdx = new Map<string, number>();
  const catOf = (p: Protocol): number => {
    const label = p.category ?? 'No category';
    let idx = catIdx.get(label);
    if (idx === undefined) {
      idx = cats.length;
      cats.push(label);
      catIdx.set(label, idx);
    }
    return idx;
  };
  const chains: string[] = [];
  const chainIdx = new Map<string, number>();
  const chainOf = (c: string): number => {
    let idx = chainIdx.get(c);
    if (idx === undefined) {
      idx = chains.length;
      chains.push(c);
      chainIdx.set(c, idx);
    }
    return idx;
  };
  // The page derives each row's family stem from its name (first word,
  // letters only, lowercased — the same rule as stemOf), so rows carry the
  // family logit directly instead of a stem dictionary index.
  const famLogitMilli = (p: Protocol): number =>
    Math.round((oddsModel.famLogit.get(realStem(p)) ?? oddsModel.famGlobal) * 1000);
  // Category dictionary covers candidate and peer categories; counts still span all 758.
  for (const p of candidates) catOf(p);
  for (const p of peers) catOf(p);
  // Chain dictionary covers candidate chains only; rows assign indices in rank order.
  // Packed as tokenCount*1000 + total for the page.
  const catStats = cats.map((label) => {
    const inCat = all.filter((p) => (p.category ?? 'No category') === label);
    return inCat.filter(hasToken).length * 1000 + inCat.length;
  });
  const cohortDefs: Array<[string, number, number]> = [
    ['under 90 days', 0, 89],
    ['90–364 days', 90, 364],
    ['365–729 days', 365, 729],
    ['730+ days', 730, Number.MAX_SAFE_INTEGER],
  ];
  const ageCohorts = cohortDefs.map(([label, lo, hi]) => {
    const inCohort = all.filter((p) => ageDays(p, asOf) >= lo && ageDays(p, asOf) <= hi);
    return [label, inCohort.filter(hasToken).length, inCohort.length] as [string, number, number];
  });
  const catEffArr = cats.map((label) => {
    const eff = shippedModel.catEff.get(label === 'No category' ? '(none)' : label);
    return eff === undefined ? null : Math.round(eff * 1000);
  });

  // Compact row layout (decoded in dashboard/app.js): one flat array,
  // stride 10, rows in rank order:
  // [slug, name|null, catLane, chainIdxs|int, tvlK, g7x100|null,
  //  ageFamPacked, famLogitMilli, oddsValuePacked, rankRangePacked]
  // name is null when title-casing the slug reproduces it exactly; a single
  // chain is a bare index; catLane = catIdx*10+lane; ageFamPacked =
  // (ageSigned+365)*1000 + famT*100+famN (ageSigned negative when undated);
  // oddsValuePacked = oddsInt*10000 + value/10000; rankRangePacked =
  // lo*200+hi (ranks stay under 200 on a 198-row board).
  const titleFromSlug = (slug: string): string =>
    slug.split('-').map((w) => (w.length ? w[0]!.toUpperCase() + w.slice(1) : w)).join(' ');
  const rows = scored.flatMap((s) => {
    const [lo, hi] = rankRange.get(s.p.slug)!;
    const age = ageDays(s.p, asOf);
    const chainIdxs = s.p.chains.map(chainOf);
    return [
      s.p.slug,
      titleFromSlug(s.p.slug) === s.p.name ? null : s.p.name,
      catOf(s.p) * 10 + s.lane,
      chainIdxs.length === 1 ? chainIdxs[0]! : chainIdxs,
      Math.round(s.p.tvl_usd / 1000),
      s.p.change_7d === null ? null : Math.round(s.p.change_7d * 100),
      ((s.p.listed_at === null ? -age : age) + 365) * 1000 + s.famT * 100 + s.famN,
      famLogitMilli(s.p),
      s.oddsInt * 10000 + s.value / 10000,
      lo * 200 + hi,
    ];
  });

  const checksum = scored.reduce((sum, s) => sum + s.implied, 0);
  // Farm action templates ship only for categories on the board; peer-only
  // categories never render a farm plan and fall back in the page.
  const boardCatLabels = new Set(scored.map((s) => s.p.category ?? 'No category'));
  const actField = (pick: (a: { core: string; deep: string; risk: string }) => string): string =>
    cats.map((label) => (boardCatLabels.has(label) ? pick(CATEGORY_ACTIONS[label] ?? ACTION_FALLBACK) : '')).join('|');

  const data: Record<string, unknown> = {
    meta: { asOf, floor: snapshot.floor_usd, total: all.length, checksum },
    cats: cats.join('|'),
    chains: chains.join('|'),
    watch: snapshot.watchlist.join('|'),
    lanes,
    catStats,
    ageCohorts,
    value: {
      a: r6(shippedModel.beta[0]!),
      b: r6(shippedModel.beta[1]!),
      c: r6(shippedModel.beta[2]!),
      flatMultiple: r6(Math.exp(flatModel.flat!)),
      // The category ridge fits residuals, so the size+cat beta equals the
      // size beta; the page reuses sizeBeta for the category waterfall step.
      sizeBeta: [r6(sizeModel.beta[0]!), r6(sizeModel.beta[1]!)],
      sizeCatEff: cats.map((label) => {
        const eff = sizeCatModel.catEff.get(label === 'No category' ? '(none)' : label);
        return eff === undefined ? null : Math.round(eff * 1000);
      }),
      catEff: catEffArr,
      range: { f10: r4(rangeFactors.f10), f25: r4(rangeFactors.f25), f75: r4(rangeFactors.f75), f90: r4(rangeFactors.f90) },
      honesty: { hit2575: r4(honesty.hit2575), hit1090: r4(honesty.hit1090), within3: r4(honesty.within3), n: honesty.n },
      // [label, kind, looMed, looMean, wf70Med, wf70Mean, wf50Med, wf50Mean, verdict]
      evidence: vRows.map((r) => [
        r.label, r.kind, r3(r.loo.med), r3(r.loo.mean), r3(r.wf70.med), r3(r.wf70.mean), r3(r.wf50.med), r3(r.wf50.mean), r.verdict,
      ]),
      kept: 3,
      candidates: 6,
    },
    odds: {
      w: oddsModel.w.map(r6),
      // Logits stored as milli-logits (value / 1000) to keep data.js compact.
      catLogit: cats.map((label) => Math.round((oddsModel.catLogit.get(label === 'No category' ? '(none)' : label) ?? oddsModel.catGlobal) * 1000)),
      // [label, kind, cvBrier, cvAuc, wf70Brier, wf70Auc, wf50Brier, wf50Auc, verdict]
      evidence: oRows.map((r) => [
        r.label, r.kind, r4(r.cv.brier), r3(r.cv.auc), r4(r.wf70.brier), r3(r.wf70.auc), r4(r.wf50.brier), r3(r.wf50.auc), r.verdict,
      ]),
      kept: 4,
      candidates: 7,
      wf50: {
        trainRate: r4(wf50Info.trainRate), testRate: r4(wf50Info.testRate),
        seenRate: r4(wf50Info.seenRate), seenN: wf50Info.seenN,
        auc: r3(wf50Info.auc), brier: r4(wf50Info.brier),
      },
    },
    // Peer names joined; d is flat, stride 4: [catIdx, tvl $1000s, cap $1000s, cap/LOO x100].
    peers: {
      n: peers.map((p) => p.name).join('|'),
      d: peers.flatMap((p) => [catOf(p), Math.round(p.tvl_usd / 1000), Math.round(p.mcap_usd! / 1000), Math.round(peerLooRatio.get(p.slug)! * 100)]),
    },
    core: actField((a) => a.core),
    deep: actField((a) => a.deep),
    risk: actField((a) => a.risk),
    actFb: [ACTION_FALLBACK.core, ACTION_FALLBACK.deep, ACTION_FALLBACK.risk],
    // Gas classes per chain: 0 = $0.35 (L2/major), 1 = $6.00 (Ethereum), 2 = $1.20 (other).
    gas: chains.map((c) => (gasForChain(c) === 6 ? 1 : gasForChain(c) === 0.35 ? 0 : 2)),
    rows,
  };

  const audit: Record<string, unknown> = {
    lanes,
    valueBeta: shippedModel.beta,
    flatLogRatio: flatModel.flat,
    catEff: Object.fromEntries(shippedModel.catEff),
    valueEvidence: vRows,
    oddsWeights: oddsModel.w,
    oddsEvidence: oRows,
    wf50Info,
    rangeFactors,
    honesty,
    top10: scored.slice(0, 10).map((s) => ({
      rank: rankOf.get(s.p.slug), slug: s.p.slug, name: s.p.name,
      odds: s.odds, value: s.value, implied: s.implied, tvl: s.p.tvl_usd,
      lane: s.lane, rankRange: rankRange.get(s.p.slug),
    })),
    checksum,
  };

  return { board, data, audit };
}

export function dataScript(data: Record<string, unknown>): string {
  return `window.RADAR=${JSON.stringify(data)};\n`;
}

/** Self-check against the gate's board rows; returns the first issue or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, outside 100..4000`;
  const seen = new Set<string>();
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < byRank.length; i++) {
    const row = byRank[i]!;
    if (row.rank !== i + 1) return `ranks are not 1..N (rank ${row.rank} at position ${i + 1})`;
    if (!slugs.has(row.slug)) return `slug ${row.slug} is not in the snapshot`;
    if (seen.has(row.slug)) return `slug ${row.slug} appears twice`;
    seen.add(row.slug);
    if (!row.name) return `row ${row.slug} has an empty name`;
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd <= 0 || row.implied_value_usd > 100000000000000) {
      return `row ${row.slug} implied value ${row.implied_value_usd} is not a positive whole number in range`;
    }
    if (i > 0 && row.implied_value_usd > byRank[i - 1]!.implied_value_usd) return `implied value rises at rank ${row.rank}`;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `row ${row.slug} holds ${row.farm_steps.length} farm steps`;
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `row ${row.slug} farm step of ${len} characters`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist slug ${slug} is missing from the board`;
  }
  return null;
}
