(() => {
'use strict';
const R = window.RADAR, V = R.value, GAS = [0.35, 6, 1.2];
const cats = R.cats.split('|'), chains = R.chains.split('|'), watch = R.watch.split('|'), actCore = R.core.split('|'), actDeep = R.deep.split('|'), actRisk = R.risk.split('|');
const peerNames = R.peers.n.split('|'), peers = peerNames.map((n, i) => [n, R.peers.d[i * 4], R.peers.d[i * 4 + 1], R.peers.d[i * 4 + 2], R.peers.d[i * 4 + 3]]);
const $ = id => document.getElementById(id), esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmtMoney = x => (x < 0 ? '-$' : '$') + Math.round(Math.abs(x)).toLocaleString('en-US');
const fmtShort = x => { const a = Math.abs(x); if (a < 1e3) return fmtMoney(x); const u = a >= 999.5e6 ? 1e9 : a >= 999.5e3 ? 1e6 : 1e3, s = u === 1e9 ? 'B' : u === 1e6 ? 'M' : 'k'; let t = (a / u).toPrecision(3); if (t.includes('.')) t = t.replace(/\.?0+$/, ''); return (x < 0 ? '-$' : '$') + t + s; };
const fmtAge = d => d >= 730 ? (d / 365).toFixed(1) + ' yr' : d >= 60 ? Math.round(d / 30.44) + ' mo' : d + ' d';
const fmtFee = x => '$' + x.toFixed(2), pct1 = x => (x * 100).toFixed(1) + '%', fmtX = x => '×' + x.toFixed(3);
const fmtG7 = g => g === null ? '—' : `<span class="${g > 0 ? 'pos' : g < 0 ? 'neg' : ''}">${g > 0 ? '+' : ''}${g.toFixed(1)}%</span>`;
const tbl = (head, body) => `<thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${body}</tbody>`, tr = cells => `<tr>${cells.map(c => `<td>${c}</td>`).join('')}</tr>`;
const chainWord = n => n === 1 ? 'chain' : 'chains', chip = v => `<span class="chip ${v}">${v}</span>`, titleFromSlug = slug => slug.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
const stemOf = name => (name.split(/\s+/)[0] || '').toLowerCase().replace(/[^\p{L}]/gu, '');
const rows = [];
for (let i = 0; i < R.rows.length; i += 10) {
const a = R.rows.slice(i, i + 10), name = a[1] === null ? titleFromSlug(a[0]) : a[1];
const ageSigned = Math.floor(a[6] / 1000) - 365, famPacked = a[6] % 1000;
const oddsInt = Math.floor(a[8] / 10000), value10k = a[8] % 10000;
rows.push({
slug: a[0], name, cat: Math.floor(a[2] / 10), lane: a[2] % 10,
chains: Array.isArray(a[3]) ? a[3] : [a[3]], tvl: a[4] * 1000, g7: a[5] === null ? null : a[5] / 100,
age: Math.abs(ageSigned), dated: ageSigned >= 0, stem: stemOf(name), famLogit: a[7], famT: Math.floor(famPacked / 100), famN: famPacked % 100,
odds: oddsInt / 100000, value: value10k * 10000, implied: Math.round(value10k * 10000 * oddsInt / 100000),
rank: rows.length + 1, rankLo: Math.floor(a[9] / 200), rankHi: a[9] % 200
});
}
const bySlug = Object.fromEntries(rows.map(r => [r.slug, r])), laneBadge = r => '<span class="bd ' + ['watch">Watchlist', 'early">Early', 'off">Off-list'][r.lane] + '</span>';
const farmChainOf = row => { let best = row.chains[0], bestGas = GAS[R.gas[best]]; row.chains.forEach(ci => { const g = GAS[R.gas[ci]]; if (g < bestGas) { best = ci; bestGas = g; } }); return { chain: chains[best], gas: bestGas }; };
const defaultDeposit = tvl => Math.max(1, Math.round(tvl * 0.0002));
const farmEconomics = (row, gas, sc) => { const drop = row.implied * sc.dropShare * (sc.deposit / (row.tvl + sc.deposit)), fees = (6 + sc.weeks) * gas, net = drop - fees, benchmark = 0.04 * sc.deposit * (sc.weeks / 52), hours = (100 + 10 * sc.weeks) / 60, netPerHour = net / hours; return { drop, fees, net, benchmark, hours, netPerHour, verdict: net > benchmark && netPerHour >= 25 ? 'FARM' : net > 0 ? 'MARGINAL' : 'SKIP' }; };
const exitThreshold = row => row.tvl * (1 - Math.max(0.1, Math.min(Math.abs((row.g7 === null ? 0 : row.g7) / 100), 0.9)));
const CORE_FRAME = 'Put {dep} to work on {name} ({chain}, {note}): ';
const secondChainOf = (row, p) => { let b = null, g = 1 / 0; row.chains.forEach(ci => { const x = GAS[R.gas[ci]]; if (chains[ci] !== p && x < g) { b = chains[ci]; g = x; } }); return b; };
function farmPlan(row, sc) {
const fc = farmChainOf(row), eco = farmEconomics(row, fc.gas, sc), endDay = 7 * sc.weeks, dep = fmtMoney(sc.deposit);
const txs = [1, 0, 1, 0, 2, 1, sc.weeks, 0, 0, 1], mins = [20, 15, 5, 10, 15, 10, 5 * sc.weeks, 5 * sc.weeks, 10, 15];
const note = sc.deposit === defaultDeposit(row.tvl) ? `plan size 0.02% of its ${fmtShort(row.tvl)} TVL` : `against its ${fmtShort(row.tvl)} TVL`;
const fill = t => t.replaceAll('{name}', row.name).replaceAll('{chain}', fc.chain).replaceAll('{dep}', dep).replaceAll('{note}', note);
const second = secondChainOf(row, fc.chain);
const mirror = second !== null ? `use this tx to mirror a small slice on ${second}, so both deployments record activity` : `no second deployment: use this tx to park the receipt token in the deepest LP`;
const actions = [
['0', `Set up a fresh ${row.name} wallet on ${fc.chain} kept only for this farm; back up the seed phrase offline (paper or steel), never a screenshot; approve the deposit token`],
['0', `Verify ${row.name} still records no token; match its ${fc.chain} contract addresses to the official docs; approve exact amounts only, never unlimited`],
['1', `Fund the wallet with ${dep} + gas on ${fc.chain} for ${row.name}; leave a gas buffer for the claim`],
['1', `${fill(actRisk[row.cat] || R.actFb[2])}; size so a full loss stays survivable; write the exit trigger down first`],
['1', `${fill(CORE_FRAME + (actCore[row.cat] || R.actFb[0]))}; save each tx hash for the tax record`],
['7', `${fill(actDeep[row.cat] || R.actFb[1])}; keep total at ${dep}; ${mirror}`],
[`7-${endDay}`, `Repeat the core ${cats[row.cat]} action on ${row.name} (${fc.chain}) weekly for ${sc.weeks} weeks to stay current; log each tx hash as you go`],
[`7-${endDay}`, `Watch ${row.name} TVL weekly; withdraw below ${fmtMoney(exitThreshold(row))} on ${fc.chain}; scan official channels for token news`],
[`${endDay}`, `Record every ${row.name} tx hash, date, amount and gas paid for taxes; total fees (${fmtMoney(eco.fees)}) and drop (${fmtMoney(eco.drop)}) vs the ${fmtMoney(eco.benchmark)} T-bill benchmark`],
[`${endDay}`, `Claim any ${row.name} airdrop on ${fc.chain} only via the official domain in its docs; save the claim tx hash and value for taxes; sell or hold per plan. Modelled net ${fmtMoney(eco.net)}`]
];
return actions.map(([day, action], i) => {
const cost = txs[i] * fc.gas;
return { day, action, cost, txs: txs[i], minutes: mins[i], text: `Day ${day} · ${action}. Cost: ${fmtFee(cost)} (${txs[i] === 1 ? '1 tx' : txs[i] + ' tx'}). Time: ${mins[i]} min hands-on.` };
});
}
const state = { lane: 'all', search: '', cat: -1, chain: -1, planMode: 'pct', dropShare: 0.07, weeks: 12, sortKey: 'rank', sortDir: 1, detailSlug: null };
const scenarioFor = row => ({ deposit: state.planMode === 'pct' ? defaultDeposit(row.tvl) : Number(state.planMode), dropShare: state.dropShare, weeks: state.weeks }), defaultScenario = row => ({ deposit: defaultDeposit(row.tvl), dropShare: 0.07, weeks: 12 });
const ecoOf = row => { const fc = farmChainOf(row); return { fc, eco: farmEconomics(row, fc.gas, scenarioFor(row)) }; };
$('snapline').innerHTML = `Snapshot <b>${esc(R.meta.asOf)}</b> · ${R.meta.total} protocols · watchlist floor <b>${fmtShort(R.meta.floor)}</b> · ranked <b>${rows.length}</b>`;
$('formula').textContent = `Implied = value if launches × odds · ln cap = ${V.a.toFixed(3)} + ${V.b.toFixed(3)}·ln TVL ${V.c < 0 ? '− ' + Math.abs(V.c).toFixed(3) : '+ ' + V.c.toFixed(3)}·ln(1+chains) + category ridge (94 peers) · Odds: category + family + age + growth (758)`;
const renderKpis = () => { const cards = [
['Value miss (WF70)', fmtX(V.evidence[3][4]), `LOO ${fmtX(V.evidence[3][2])}`],
['Range honesty', pct1(V.honesty.hit1090), `P25–P75 ${pct1(V.honesty.hit2575)} · ×3 ${pct1(V.honesty.within3)}`],
['Odds Brier (CV)', R.odds.evidence[4][2].toFixed(4), `base ${R.odds.evidence[0][2].toFixed(4)} · WF70 ${R.odds.evidence[4][4].toFixed(4)}`],
['Terms kept', `value ${V.kept}/${V.candidates} · odds ${R.odds.kept}/${R.odds.candidates}`, 'controls shown'],
['FARM verdicts', String(rows.filter(r => ecoOf(r).eco.verdict === 'FARM').length), `${rows.length} ranked`],
['Watchlist covered', `${R.lanes.watch}/${watch.length}`, `${rows.length} ranked`]
];
$('kpis').innerHTML = cards.map(c => `<div class="kpi"><div class="kl">${c[0]}</div><div class="kval">${c[1]}</div><div class="ksub">${c[2]}</div></div>`).join(''); };
const L = R.lanes;
const seg = (n, c, l) => `<span style="width:${(n / L.total * 100).toFixed(1)}%;background:${c}">${l} ${n}</span>`;
$('accounting').innerHTML = `<div class="accbar">${seg(L.ranked, 'var(--mint)', 'Ranked')}${seg(L.recorded, 'var(--sky)', 'Recorded')}${seg(L.setAside, 'var(--rose)', 'Set aside')}</div>` +
`<div class="accsub"><b>${L.total} accounted</b> · ranked: ${L.watch} watchlist · ${L.early} early &lt;${fmtShort(R.meta.floor)} · ${L.off} off-list ≥floor · recorded: ${L.pricedPeers} priced · ${L.recordedSetAsideCat} set-aside · ${L.recordedNoCapElse} no cap · set aside: ${L.setAsideCat} category · ${L.setAsideName} name</div>`;
const renderIntegrity = () => { const watchOk = watch.filter(s => bySlug[s]).length, recomputed = rows.reduce((s, r) => s + r.implied, 0), mark = ok => ok ? '<span class="ok">✓</span>' : '<span class="bad">✗</span>';
$('integrity').innerHTML = `Recompute: rows <b>${rows.length}/${L.ranked}</b> ${mark(rows.length === L.ranked)} · ranks 1..${rows.length} ${mark(rows.every((r, i) => r.rank === i + 1))} · stored <b>${fmtMoney(R.meta.checksum)}</b> = recompute <b>${fmtMoney(recomputed)}</b> ${mark(recomputed === R.meta.checksum)} · watchlist <b>${watchOk}/${watch.length}</b> ${mark(watchOk === watch.length)} · ledger ${L.total} ${mark(L.ranked + L.recorded + L.setAside === L.total)} · implied = value×odds/row`; };
const evRows = (ev, fmtCells) => ev.map(r => `<tr${r[1] === 'shipped' ? ' class="shipped"' : ''}>${fmtCells(r).map(c => `<td>${c}</td>`).join('')}<td class="verdict">${esc(r[8])}</td></tr>`).join('');
$('valueEvidence').innerHTML = tbl(['Term', 'LOO ×·mean', 'WF70 ×·mean', 'WF50 ×·mean', 'Verdict'],
evRows(V.evidence, r => [esc(r[0]), `${fmtX(r[2])} (${r[3].toFixed(3)})`, `${fmtX(r[4])} (${r[5].toFixed(3)})`, `${fmtX(r[6])} (${r[7].toFixed(3)})`]));
$('oddsEvidence').innerHTML = tbl(['Term', 'CV Brier·AUC', 'WF70 Brier·AUC', 'WF50 Brier·AUC', 'Verdict'],
evRows(R.odds.evidence, r => [esc(r[0]), `${r[2].toFixed(4)} · ${r[3].toFixed(3)}`, `${r[4].toFixed(4)} · ${r[5].toFixed(3)}`, `${r[6].toFixed(4)} · ${r[7].toFixed(3)}`]));
$('valueNote').textContent = 'Keep rule: median miss falls on LOO + WF70, mean does not rise. Age, growth and the control fail it.';
const W = R.odds.wf50;
$('oddsNote').textContent = `WF50 Brier ${W.brier.toFixed(4)} shown: newest dated half records a token ${pct1(W.testRate)} vs ${pct1(W.trainRate)} oldest; train-seen stems ${pct1(W.seenRate)} (n=${W.seenN}). Family read inside this snapshot. AUC ${W.auc.toFixed(3)} still ranks; CV + WF70 decide keeps.`;
$('honesty').textContent = `Range honesty (5-fold): P25–P75 held ${pct1(V.honesty.hit2575)} of caps (50% target), P10–P90 ${pct1(V.honesty.hit1090)} (80%); LOO within ×3 for ${pct1(V.honesty.within3)}/${V.honesty.n} peers. Ranges are implied (value range × odds); board money rounded, exact in detail.`;
const COLS = [['rank', 'Rank'], ['name', 'Protocol', 1], ['tvl', 'TVL'], ['g7', '7D'], ['age', 'Age'], ['odds', 'Token odds'], ['value', 'If it launches'], ['implied', 'Implied'], ['range', 'Implied P25–P75'], ['verdict', 'Verdict'], ['netph', 'Net/hour']];
const filteredRows = () => { const q = state.search.trim().toLowerCase(); return rows.filter(r => { if ((state.lane === 'watch' && r.lane !== 0) || (state.lane === 'early' && r.lane !== 1)) return false; if (['FARM', 'MARGINAL', 'SKIP'].includes(state.lane) && ecoOf(r).eco.verdict !== state.lane) return false; if (state.cat >= 0 && r.cat !== state.cat) return false; if (state.chain >= 0 && !r.chains.includes(state.chain)) return false; return !q || r.name.toLowerCase().includes(q) || r.slug.includes(q); }); };
function renderBoard() {
$('boardHead').innerHTML = COLS.map(c => `<th data-key="${c[0]}"${c[2] ? ' class="left"' : ''}>${c[1]}${state.sortKey === c[0] ? ` <span class="arrow">${state.sortDir === 1 ? '↑' : '↓'}</span>` : ''}</th>`).join('');
const ecoMap = Object.fromEntries(rows.map(r => [r.slug, ecoOf(r).eco]));
const sv = r => ({ rank: r.rank, name: r.name.toLowerCase(), tvl: r.tvl, g7: r.g7 === null ? -1e18 : r.g7, age: r.age, odds: r.odds, value: r.value, implied: r.implied, range: r.implied * V.range.f25, verdict: ecoMap[r.slug].net, netph: ecoMap[r.slug].netPerHour })[state.sortKey];
const list = filteredRows().sort((a, b) => { const va = sv(a), vb = sv(b); return va < vb ? -state.sortDir : va > vb ? state.sortDir : a.rank - b.rank; });
const counts = { FARM: 0, MARGINAL: 0, SKIP: 0 };
rows.forEach(r => counts[ecoMap[r.slug].verdict]++);
$('showing').textContent = `Showing ${list.length}/${rows.length} · FARM ${counts.FARM} · MARGINAL ${counts.MARGINAL} · SKIP ${counts.SKIP} · click a row.`;
$('boardBody').innerHTML = list.map(r => {
const e = ecoMap[r.slug];
return `<tr data-slug="${esc(r.slug)}"><td class="rc">${r.rank}<div class="rr">${r.rankLo}–${r.rankHi}</div></td>` +
`<td class="left"><span class="pn">${esc(r.name)}</span>${laneBadge(r)}<div class="ps">${esc(cats[r.cat])} · ${r.chains.length} ${chainWord(r.chains.length)}</div></td>` +
`<td>${fmtShort(r.tvl)}</td><td>${fmtG7(r.g7)}</td><td>${fmtAge(r.age)}${r.dated ? '' : '*'}</td>` +
`<td><span class="ob"><i style="width:${Math.round(r.odds * 100)}%"></i></span>${pct1(r.odds)}</td>` +
`<td>${fmtShort(r.value)}</td><td><b>${fmtShort(r.implied)}</b></td>` +
`<td>${fmtShort(r.implied * V.range.f25)}–${fmtShort(r.implied * V.range.f75)}</td>` +
`<td>${chip(e.verdict)} ${fmtMoney(e.net)}<div class="vs">${fmtMoney(e.drop)} drop − ${fmtMoney(e.fees)} fees</div></td>` +
`<td>${fmtMoney(e.netPerHour)}</td></tr>`;
}).join('');
renderKpis();
}
const nearestPeers = row => { const lnTvl = Math.log(row.tvl), dist = p => Math.abs(Math.log(p[2] * 1000) - lnTvl), same = peers.filter(p => p[1] === row.cat).sort((a, b) => dist(a) - dist(b)), picked = same.slice(0, 8); if (picked.length < 8) picked.push(...peers.filter(p => !picked.includes(p)).sort((a, b) => dist(a) - dist(b)).slice(0, 8 - picked.length)); return { peers: picked, sameCount: same.length, filled: picked.length - Math.min(8, same.length) }; };
const openDetail = slug => { if (!bySlug[slug]) return; state.detailSlug = slug; $('boardView').hidden = true; $('detailView').hidden = false; renderDetail(bySlug[slug]); scrollTo(0, 0); };
const closeDetail = () => { state.detailSlug = null; $('detailView').hidden = true; $('boardView').hidden = false; };
function renderDetail(row) {
const sc = scenarioFor(row), fc = farmChainOf(row), eco = farmEconomics(row, fc.gas, sc), plan = farmPlan(row, sc), lnTvl = Math.log(row.tvl);
const preds = [Math.round(row.tvl * V.flatMultiple), Math.round(Math.exp(V.sizeBeta[0] + V.sizeBeta[1] * lnTvl)), Math.round(Math.exp(V.sizeBeta[0] + V.sizeBeta[1] * lnTvl) * (V.sizeCatEff[row.cat] === null ? 1 : V.sizeCatEff[row.cat] / 1000)), row.value];
const ev = V.evidence;
const wfLabels = [`Flat median (${fmtX(V.flatMultiple)} of TVL)`, '+ size curve', `+ category ridge (${esc(cats[row.cat])} ${V.catEff[row.cat] === null ? '×1.000, no peers' : fmtX(V.catEff[row.cat] / 1000)})`, `+ chains (${row.chains.length} ${chainWord(row.chains.length)}, coef ${V.c.toFixed(3)})`];
const wfRows = wfLabels.map((label, i) => tr([label, fmtMoney(preds[i]), i === 0 ? '×1.000' : fmtX(preds[i] / preds[i - 1]), `${fmtX(ev[i][2])} · ${fmtX(ev[i][4])}`])).join('') +
tr(['<b>Value if it launches</b>', `<b>${fmtMoney(row.value)}</b>`, '', '']) +
tr([`× token odds ${pct1(row.odds)}`, `<b>${fmtMoney(row.implied)}</b> implied`, '', '']);
const w = R.odds.w, ageFeat = Math.log1p(row.age) - 6, growthFeat = Math.max(-0.5, Math.min(2.0, (row.g7 === null ? 0 : row.g7) / 100));
const z = w[0] + w[1] * R.odds.catLogit[row.cat] / 1000 + w[2] * row.famLogit / 1000 + w[3] * ageFeat + w[4] * growthFeat;
const cohort = R.ageCohorts[row.age <= 89 ? 0 : row.age <= 364 ? 1 : row.age <= 729 ? 2 : 3];
const catStat = R.catStats[row.cat];
const contrib = (i, f) => `${(w[i] * f).toFixed(3)} (w ${w[i].toFixed(2)})`;
const oddsRows = [['Intercept', '758', w[0].toFixed(3)], ['Category', `${esc(cats[row.cat])} — ${Math.floor(catStat / 1000)}/${catStat % 1000} record a token`, contrib(1, R.odds.catLogit[row.cat] / 1000)], ['Family record', `stem “${esc(row.stem)}” — ${row.famT}/${row.famN} in family record a token`, contrib(2, row.famLogit / 1000)], ['Age', `${fmtAge(row.age)} (${row.age}d${row.dated ? '' : ', undated = 365d'}) — cohort ${esc(cohort[0])}: ${cohort[1]}/${cohort[2]}`, contrib(3, ageFeat)], ['7d growth', row.g7 === null ? 'unreported → 0' : `${pct1(row.g7 / 100)} → feature ${growthFeat.toFixed(3)}`, contrib(4, growthFeat)], ['<b>Token odds</b>', `page recompute ${pct1(1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z)))))}`, `<b>${pct1(row.odds)}</b>`]].map(r => `<tr><td>${r[0]}</td><td class="note">${r[1]}</td><td>${r[2]}</td></tr>`).join('');
const near = nearestPeers(row), deposits = [1000, 3000, 10000, 30000];
const grid = [0.035, 0.07, 0.14].map(s => `<tr><td>${pct1(s)}</td>${deposits.map(d => { const n = farmEconomics(row, fc.gas, { deposit: d, dropShare: s, weeks: sc.weeks }).net; return `<td class="${n > 0 ? 'hot' : 'cold'}">${fmtMoney(n)}</td>`; }).join('')}</tr>`).join('');
const tested = `<p class="tst"><b>Value out:</b> ${[4, 5, 6].map(i => `${esc(ev[i][0])} LOO ${fmtX(ev[i][2])} · WF70 ${fmtX(ev[i][4])} (${esc(ev[i][8])})`).join('; ')}.</p>` +
`<p class="tst"><b>Odds out:</b> ${[5, 6, 7].map(i => { const r = R.odds.evidence[i]; return `${esc(r[0])} CV ${r[2].toFixed(4)} · WF70 ${r[4].toFixed(4)} (${esc(r[8])})`; }).join('; ')}.</p>`;
const feeBase = (6 + sc.weeks) * fc.gas * (row.tvl + sc.deposit);
const kv = [['Deposit', fmtMoney(sc.deposit) + (state.planMode === 'pct' ? ' (0.02% of TVL)' : '')], ['Drop', fmtMoney(eco.drop)], ['Fees', `${fmtMoney(eco.fees)} (${6 + sc.weeks} tx)`], ['Net', `<b>${fmtMoney(eco.net)}</b>`], ['Hands-on', `${eco.hours.toFixed(2)} h → ${fmtMoney(eco.netPerHour)}/h`], ['Benchmark', fmtMoney(eco.benchmark)], ['Verdict', chip(eco.verdict)], ['Breakeven share', pct1(feeBase / (row.implied * sc.deposit))], ['Breakeven odds', pct1(feeBase / (row.value * sc.dropShare * sc.deposit))], ['Exit rule', `withdraw below ${fmtMoney(exitThreshold(row))} TVL`]];
const card = (title, inner) => `<div class="dc"><h3>${title}</h3>${inner}</div>`;
const left = [card('How the figure is made',
`<table class="dt">${tbl(['Step', 'Prediction', '× step', 'Miss LOO · WF70'], wfRows)}</table>` +
`<p class="tst">Implied range (LOO × odds ${pct1(row.odds)}): P25–P75 ${fmtShort(row.implied * V.range.f25)}–${fmtShort(row.implied * V.range.f75)} · P10–P90 ${fmtShort(row.implied * V.range.f10)}–${fmtShort(row.implied * V.range.f90)}.</p>`),
card('Odds decomposition', `<table class="dt">${tbl(['Term', 'Evidence', 'Log-odds'], oddsRows)}</table>${tested}`),
card('Nearest priced peers',
`<table class="dt">${tbl(['Peer', 'TVL', 'Cap', 'Cap/TVL', 'Cap ÷ LOO model'], near.peers.map(p => tr([esc(p[0]), fmtShort(p[2] * 1000), fmtShort(p[3] * 1000), (p[3] / p[2]).toFixed(3), fmtX(p[4] / 100)])).join(''))}</table>` +
`<p class="tst">${near.filled > 0 ? `${near.sameCount} priced peer(s) in category; last ${near.filled} row(s) nearest overall.` : 'Same category, nearest by |ln TVL|; Cap ÷ LOO >×1 = richer than model.'} Peer $ at $1k.</p>`)
].join('');
const right = [card(`Farm verdict — ${esc(fc.chain)} (gas ${fmtFee(fc.gas)}/tx)`,
`<dl class="kv">${kv.map(p => `<dt>${p[0]}</dt><dd>${p[1]}</dd>`).join('')}</dl>` +
`<h3 style="margin-top:8px">Sensitivity — net</h3><table class="dt grid">${tbl(['Share \\ Deposit', ...deposits.map(fmtMoney)], grid)}</table>`),
card('Farm plan — 10 steps',
plan.map((s, i) => `<div class="step"><b class="sn">${i + 1}</b><div class="sb"><span class="sch">Day ${esc(s.day)}</span><span class="sch">${fmtFee(s.cost)} · ${s.txs} tx</span><span class="sch">${s.minutes} min</span><div class="st">${esc(s.action)}.</div></div></div>`).join(''))
].join('');
$('detail').innerHTML =
`<div class="dh"><h2>${esc(row.name)}</h2>${laneBadge(row)}` +
`<span class="dm">Rank <b>${row.rank}</b> (bootstrap ${row.rankLo}–${row.rankHi}) · ${esc(cats[row.cat])} · ${row.chains.map(ci => esc(chains[ci])).join(', ')}</span>` +
`<span class="dm">TVL ${fmtShort(row.tvl)} · 7D ${row.g7 === null ? '—' : pct1(row.g7 / 100)} · age ${fmtAge(row.age)}${row.dated ? '' : '*'} (${row.age}d) · implied <b>${fmtShort(row.implied)}</b></span>${chip(eco.verdict)}</div>` +
`<div class="dg"><div>${left}</div><div>${right}</div></div>`;
}
const LANE_TABS = [['all', 'All'], ['FARM', 'FARM'], ['MARGINAL', 'Marginal'], ['SKIP', 'Skip'], ['watch', 'Watchlist'], ['early', 'Early']];
const renderTabs = () => { $('laneTabs').innerHTML = LANE_TABS.map(t => `<button data-lane="${t[0]}"${state.lane === t[0] ? ' class="active"' : ''}>${t[1]}</button>`).join(''); };
const fillSelects = () => {
const byLabel = l => (a, b) => l[a] < l[b] ? -1 : 1;
const opts = (vals, l, all) => `<option value="-1">${all}</option>` + vals.map(ci => `<option value="${ci}">${esc(l[ci])}</option>`).join('');
const uniq = a => [...new Set(a)];
$('catSelect').innerHTML = opts(uniq(rows.map(r => r.cat)).sort(byLabel(cats)), cats, 'All categories'); $('chainSelect').innerHTML = opts(uniq(rows.flatMap(r => r.chains)).sort(byLabel(chains)), chains, 'All chains'); };
const refresh = () => { $('scenote').textContent = `Scenario ${state.planMode === 'pct' ? 'plan 0.02% TVL' : 'plan ' + fmtMoney(Number(state.planMode))} · drop ${pct1(state.dropShare)} · ${state.weeks} wk · default (0.02%, 7%, 12 wk).`;
$('dropShareVal').textContent = pct1(state.dropShare); $('weeksVal').textContent = state.weeks + ' wk'; renderBoard(); if (state.detailSlug) renderDetail(bySlug[state.detailSlug]); };
const on = (id, ev, fn) => $(id).addEventListener(ev, fn);
on('search','input',e=>{state.search=e.target.value;renderBoard()});
on('catSelect','change',e=>{state.cat=+e.target.value;renderBoard()});
on('chainSelect','change',e=>{state.chain=+e.target.value;renderBoard()});
on('planSize','change',e=>{state.planMode=e.target.value;refresh()});
on('dropShare','input',e=>{state.dropShare=+e.target.value/100;refresh()});
on('weeks','input',e=>{state.weeks=+e.target.value;refresh()});
on('reset','click',()=>{Object.assign(state,{lane:'all',search:'',cat:-1,chain:-1,planMode:'pct',dropShare:0.07,weeks:12,sortKey:'rank',sortDir:1});[['search',''],['catSelect','-1'],['chainSelect','-1'],['planSize','pct'],['dropShare','7'],['weeks','12']].forEach(([id,v])=>{$(id).value=v});renderTabs();refresh()});
on('back','click',closeDetail);
const download = (name, text, type) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(a.href); };
const EXPORT_COLS = [['rank', r => r.rank], ['slug', r => r.slug], ['name', r => r.name], ['category', r => cats[r.cat]], ['chains', r => r.chains.map(ci => chains[ci]).join(';')], ['tvl_usd', r => r.tvl], ['change_7d', r => r.g7], ['age_days', r => r.age], ['token_odds', r => r.odds], ['value_if_launches_usd', r => r.value], ['implied_value_usd', r => r.implied], ['verdict', r => ecoOf(r).eco.verdict], ['net_usd', r => Math.round(ecoOf(r).eco.net)], ['net_per_hour_usd', r => Math.round(ecoOf(r).eco.netPerHour)]];
on('dlCsv','click',()=>{const cell=v=>{const s=v===null?'':String(v);return s.includes(',')||s.includes('"')?`"${s.replace(/"/g,'""')}"`:s};download('family-ledger-board.csv',EXPORT_COLS.map(c=>c[0]).join(',')+'\n'+filteredRows().map(r=>EXPORT_COLS.map(([,fn])=>cell(fn(r))).join(',')).join('\n')+'\n','text/csv')});
on('dlJson','click',()=>download('family-ledger-board.json',JSON.stringify(filteredRows().map(r=>Object.fromEntries(EXPORT_COLS.map(([k,fn])=>[k,fn(r)]))),null,2)+'\n','application/json'));
function farmScan() {
const counts = {}; let first = null;
rows.forEach(r => { if (farmEconomics(r, farmChainOf(r).gas, defaultScenario(r)).verdict === 'FARM') { if (first === null) first = r.slug; counts[r.cat] = (counts[r.cat] || 0) + 1; } });
let topCat = -1;
Object.keys(counts).forEach(k => { const ci = +k; if (topCat < 0 || counts[k] > counts[topCat] || (counts[k] === counts[topCat] && cats[ci] < cats[topCat])) topCat = ci; });
return { first: first || rows[0].slug, topCat };
}
window.__radar = { impliedFor: slug => bySlug[slug].implied, stepsFor: slug => farmPlan(bySlug[slug], defaultScenario(bySlug[slug])).map(s => s.text), firstFarm: () => farmScan().first, topFarmCat: () => { const ci = farmScan().topCat; return ci < 0 ? null : cats[ci]; }, visibleBoardRows: () => [...document.querySelectorAll('#boardBody tr')].filter(t => { const r = t.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; }).length, openDetail };
$('boardHead').addEventListener('click', e => { const th = e.target.closest('th'); if (!th) return; const key = th.getAttribute('data-key'); if (state.sortKey === key) state.sortDir = -state.sortDir; else { state.sortKey = key; state.sortDir = key === 'rank' || key === 'name' ? 1 : -1; } renderBoard(); });
$('boardBody').addEventListener('click', e => { const trEl = e.target.closest('tr'); if (trEl) openDetail(trEl.getAttribute('data-slug')); });
$('laneTabs').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; state.lane = b.getAttribute('data-lane'); renderTabs(); renderBoard(); });
renderTabs(); fillSelects(); renderIntegrity(); refresh();
const shot = new URLSearchParams(location.search).get('shot');
if (shot === 'detail') { openDetail(farmScan().first); $('detailView').scrollIntoView(); }
else if (shot === 'filtered') { state.lane = 'FARM'; state.cat = farmScan().topCat; $('catSelect').value = String(state.cat); renderTabs(); renderBoard(); }
requestAnimationFrame(() => { window.__shotReady = true; });
})();