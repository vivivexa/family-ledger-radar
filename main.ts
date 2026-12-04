// Family Ledger — token launch radar for make.fun bounty token-radar-01.
//
// Reads the sealed snapshot, fits the value and odds models at runtime,
// writes the ranked board, the dashboard with fresh data, the screenshots
// and the judge dossier. Node standard library only; runs twice in the
// grader sandbox with a read-only repository, so nothing here writes into
// the repository tree: dashboard files are copied out, and data.js is
// written fresh into the output dashboard at mode 0644 (never copied over).

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65536;
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function argValue(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

const inputArg = argValue('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`family ledger: no snapshot at ${inputFile}\n`);
  process.exit(2);
}
const out = argValue('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, data } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`family ledger: board refused by self-check: ${issue}\n`);
  process.exit(1);
}

const dashOut = join(out, 'dashboard');
const shotsOut = join(out, 'screenshots');
mkdirSync(dashOut, { recursive: true });
mkdirSync(shotsOut, { recursive: true });

writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);

/** Copy one regular file out of the read-only repo, clearing any stale copy first. */
function copyOut(from: string, to: string): void {
  rmSync(to, { force: true });
  copyFileSync(from, to);
}

// Dashboard: copy the page files, but write data.js fresh — the repo copy is
// read-only in the grader and must never be copied then overwritten.
for (const name of readdirSync(join(here, 'dashboard'))) {
  if (name.startsWith('.') || name === 'data.js') continue;
  const from = join(here, 'dashboard', name);
  if (!statSync(from).isFile()) continue;
  copyOut(from, join(dashOut, name));
}
const dataPath = join(dashOut, 'data.js');
rmSync(dataPath, { force: true });
writeFileSync(dataPath, dataScript(data), { mode: 0o644 });

const shots: string[] = [];
for (const name of readdirSync(join(here, 'screenshots'))) {
  if (name.startsWith('.')) continue;
  const from = join(here, 'screenshots', name);
  if (!statSync(from).isFile()) continue;
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`family ledger: screenshots/${name}: invalid image name\n`);
    process.exit(1);
  }
  copyOut(from, join(shotsOut, name));
  shots.push(name);
}
if (shots.length < 3) {
  process.stderr.write(`family ledger: screenshots/ holds ${shots.length} images, need 3\n`);
  process.exit(1);
}

writeFileSync(
  join(out, 'dossier.json'),
  buildDossier(out, {
    text_max_bytes: TEXT_MAX_BYTES,
    screenshots: { max: 4, max_bytes: 524288 },
    dashboard: { max_files: 400, max_bytes: 4194304 },
  }),
);

process.stdout.write(
  `family ledger: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} watchlist, ${board.length} board rows\n` +
    `family ledger: wrote board.json, dashboard/data.js, dashboard (${readdirSync(dashOut).length} files), screenshots (${shots.length}) and dossier.json to ${out}\n`,
);
