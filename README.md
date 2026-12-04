# Family Ledger — token launch radar

![make.fun bounty](https://make.fun/badge/token-radar-01.svg)
![rank](https://make.fun/badge/token-radar-01/vivivexa/family-ledger-radar/rank.svg)
![reward](https://make.fun/badge/token-radar-01/vivivexa/family-ledger-radar/reward.svg)

Entry for the make.fun bounty [Build the best token launch radar](https://make.fun/c/token-radar-01).

Family Ledger reads the sealed DefiLlama snapshot (758 protocols), works out
which protocols still record no token and are not wrapped, staked, bridged,
versioned or exchange products of one that trades, and ranks the 198
candidates by implied value: what a token would be worth if it launched,
times the odds that one does.

- **Value if it launches** — a log-linear fit on the 94 priced peers
  (ln cap = a + b·ln TVL + c·ln(1+chains)) plus a category ridge, with
  leave-one-out and walk-forward evidence for every term.
- **Token odds** — a logistic regression on category, family record (the
  token rate of the protocol's name stem), age and 7d growth, kept only
  where Brier improves on both 5-fold CV and walk-forward-70.
- **Farm plans** — ten concrete steps per protocol with transaction counts,
  gas-priced costs and hands-on minutes, under a default plan size of
  0.02% of TVL; the dashboard recomputes verdicts live.

The dashboard is a static page with no network: board, filters, sortable
columns, a detail view per protocol with the value waterfall, odds
decomposition, nearest priced peers, sensitivity grid and breakevens.

## Run

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Node 22.18 or later, standard library only. The program writes
`out/board.json`, `out/dashboard/` (with fresh `data.js`),
`out/screenshots/` and `out/dossier.json`.

## Layout

- `main.ts` — entry point; writes every output, dossier last.
- `lib/model.ts` — snapshot parsing, lanes, value model, odds model,
  evidence, bootstrap rank ranges, board and dashboard data.
- `lib/farm.ts` — farm economics, verdicts, sensitivity, breakevens,
  exit rule and the 10-step farm plans.
- `dashboard/` — `index.html`, `app.css`, `app.js`, generated `data.js`.
- `vendor/makefun-board.ts` — the kit's dossier library, copied byte for byte.
- `screenshots/` — board, detail and filtered views at 1280×1024.

MIT licensed; see `LICENSE`.
