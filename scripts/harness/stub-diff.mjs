// stub-diff.mjs — golden-diff harness (PLAN step 13, draw-by react-port).
//
// Proves the game module passed as ARG has the same observable behavior as the
// pre-extraction goldens (doc 04 §5.3). The harness REPORTS divergences; it
// never fixes, allowlists, suppresses, or regenerates anything — the parent
// adjudicates.
//
// MECHANICS REUSE (locked): the new side is run by spawning run-game.mjs
// VERBATIM per fixture (`node run-game.mjs <module> <fixture> --out <tmp>`).
// That guarantees the same dom-stub, the same stub-net, the same trace keys
// {emitted, feed, mutations, focus, ctx, ticks}, and the SAME deterministic
// fake-clock schedule the step-6 goldens were captured with (T0 = min numeric
// deadline − 30s; +250ms per event; 20-step final sweep) — the schedule is
// shared by construction, zero duplicated clock code.
//
// OLD SIDE: the 6 frozen goldens in scripts/harness/goldens/ (read-only).
// NEW SIDE: each fixture through the CLI module via run-game.mjs.
//
// DIFF SURFACES (doc 04 §5.3): emitted, feed, mutations, focus, ctx.
//   * entries are compared STRUCTURALLY by index (all fields except the
//     runner/stub `seq` — a global counter that legitimately shifts when the
//     new side writes differently; seq is printed for context, never judged);
//   * `ticks` are NOT diffed (identical by construction — same schedule);
//   * snapshot transitions are not part of the trace surface; new-side traces
//     are kept in a temp dir (printed) as a debug aid only.
//
// LABELING (heuristic, best-effort — the parent adjudicates): each divergence
// is labeled WATCHLIST-(a..f) per the parent's watchlist or NEW-FINDING.
// Unmatched divergences are reported verbatim as NEW-FINDING.
//
// OUTPUT: per divergence — fixture, surface, index, old vs new; then exactly
// "N divergences" (exit 1) or "0 divergences" (exit 0). Step 14's gate reads
// the exit code.
//
// Usage:
//   node scripts/harness/stub-diff.mjs <game-module-path>
// Example:
//   node scripts/harness/stub-diff.mjs public/js/game-adapter.js

import { readFile } from 'node:fs/promises';
import { mkdtempSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..'); // draw-by project root
const RUN_GAME = join(HERE, 'run-game.mjs');
const GOLDENS_DIR = join(HERE, 'goldens');
const FIXTURES_DIR = join(ROOT, 'scripts', 'fixtures');

// The 6 frozen fixtures (names shared by fixtures/ and goldens/).
const FIXTURES = [
  'sync-full',
  'async-seal-reconnect',
  'async-timeout',
  'async-autoseal',
  'modes-pause-resume',
  'modes-room-codes',
];

// Diff surfaces per doc 04 §5.3 (ticks excluded — identical by construction).
const SURFACES = ['emitted', 'feed', 'mutations', 'focus', 'ctx'];

const MAX_REPORT_PER_SURFACE = 25; // cap report noise; count stays exact

// ---------------------------------------------------------------------------
// structural comparison (seq excluded; everything else judged by index)
// ---------------------------------------------------------------------------

function structuralKey(surface, entry) {
  if (surface === 'emitted') {
    return JSON.stringify({ name: entry.name, payload: entry.payload });
  }
  const { seq: _seq, ...rest } = entry;
  return JSON.stringify(rest);
}

function diffSurface(surface, oldArr, newArr) {
  const divs = [];
  const n = Math.max(oldArr.length, newArr.length);
  for (let i = 0; i < n; i++) {
    const o = oldArr[i];
    const w = newArr[i];
    if (o === undefined && w === undefined) continue;
    if (o === undefined) {
      divs.push({ index: i, kind: 'new-only', old: o, next: w });
    } else if (w === undefined) {
      divs.push({ index: i, kind: 'old-only', old: o, next: w });
    } else if (structuralKey(surface, o) !== structuralKey(surface, w)) {
      divs.push({ index: i, kind: 'mismatch', old: o, next: w });
    }
  }
  return divs;
}

// ---------------------------------------------------------------------------
// watchlist labeling heuristics (best-effort; parent adjudicates)
// ---------------------------------------------------------------------------

function label(div, surface) {
  const both = { old: div.old, next: div.next };
  const text = JSON.stringify(both);
  const el = String((div.next ?? div.old ?? {}).el ?? '');
  const prop = String((div.next ?? div.old ?? {}).prop ?? '');
  const val = String((div.next ?? div.old ?? {}).value ?? '');

  // (c) emit(name, undefined): one side recorded a null payload, the other
  //     sent a non-null value (both sides pass through jsonSafe, so this only
  //     fires when exactly one side's payload is null).
  if (surface === 'emitted') {
    const po = div.old?.payload;
    const pw = div.next?.payload;
    if ((po === null || po === undefined) !== (pw === null || pw === undefined)) {
      return 'WATCHLIST-(c)';
    }
    return 'NEW-FINDING';
  }

  // (a) resumed-waiting vote button: 'Waiting…' text or vote/resume disabled.
  if (/Waiting/i.test(text)) return 'WATCHLIST-(a)';
  if (prop === 'disabled' && /vote|resume/i.test(el)) return 'WATCHLIST-(a)';

  // (d) chip reseeding: any divergence on a player-chip element.
  if (/chip/i.test(el)) return 'WATCHLIST-(d)';

  // (f) guess-input clear: any divergence on the guess input/form.
  if (/guess/i.test(el)) return 'WATCHLIST-(f)';

  // (e) countdown/timer text: timer-ish element or numeric countdown text.
  if (/timer|countdown/i.test(el)) return 'WATCHLIST-(e)';
  if (prop === 'textContent' && (/^\d{1,3}s?$/.test(val) || /^\d+:\d{2}/.test(val))) {
    return 'WATCHLIST-(e)';
  }

  // (b) extra init writes: new-only mutations near the head of the log
  //     (initial applySnapshot writes land before any gameplay divergence).
  if (surface === 'mutations' && div.kind === 'new-only' && div.index < 10) {
    return 'WATCHLIST-(b)';
  }

  return 'NEW-FINDING';
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function main() {
  const positional = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const flags = process.argv.slice(2).filter((a) => a.startsWith('--'));
  if (flags.length > 0) throw new Error(`unknown flag: ${flags[0]}`);
  if (positional.length !== 1) {
    throw new Error('usage: node scripts/harness/stub-diff.mjs <game-module-path>');
  }
  const gamePath = resolve(positional[0]);

  console.log(`stub-diff: module=${gamePath}`);
  console.log(`  old side: frozen goldens in ${GOLDENS_DIR} (read-only)`);
  console.log('  new side: run-game.mjs per fixture (shared clock schedule); ticks not diffed');

  const tmpRoot = mkdtempSync(join(tmpdir(), 'stub-diff-'));
  console.log(`  new-side traces (debug aid): ${tmpRoot}`);

  let total = 0;
  let errored = 0;

  for (const name of FIXTURES) {
    const golden = JSON.parse(await readFile(join(GOLDENS_DIR, `${name}.json`), 'utf8'));
    const tracePath = join(tmpRoot, `${name}.trace.json`);
    const fixturePath = join(FIXTURES_DIR, `${name}.json`);

    const res = spawnSync(
      process.execPath,
      [RUN_GAME, gamePath, fixturePath, '--out', tracePath],
      { cwd: ROOT, encoding: 'utf8' },
    );
    if (res.status !== 0) {
      errored++;
      console.log(`\nfixture ${name}: NEW-SIDE RUN FAILED (exit ${res.status})`);
      const detail = (res.stderr || res.stdout || '').trim();
      if (detail) console.log(detail.split('\n').map((l) => `    ${l}`).join('\n'));
      continue;
    }

    const next = JSON.parse(await readFile(tracePath, 'utf8'));
    console.log(`\nfixture ${name}: new side ok (${tracePath})`);

    for (const surface of SURFACES) {
      const oldArr = Array.isArray(golden[surface]) ? golden[surface] : [];
      const newArr = Array.isArray(next[surface]) ? next[surface] : [];
      const divs = diffSurface(surface, oldArr, newArr);
      if (divs.length === 0) continue;
      total += divs.length;
      console.log(`  ${surface}: ${divs.length} divergence(s)`);
      for (const div of divs.slice(0, MAX_REPORT_PER_SURFACE)) {
        const tag = label(div, surface);
        console.log(
          `    [${surface} #${div.index}] ${tag} ${div.kind}` +
            `\n      old=${JSON.stringify(div.old)}` +
            `\n      new=${JSON.stringify(div.next)}`,
        );
      }
      if (divs.length > MAX_REPORT_PER_SURFACE) {
        console.log(`    ... and ${divs.length - MAX_REPORT_PER_SURFACE} more`);
      }
    }
  }

  if (errored > 0) {
    console.log(`\nfixture errors: ${errored} (see above)`);
  }
  console.log(`\n${total} divergences`);
  process.exitCode = total > 0 || errored > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error(`stub-diff: FAILED — ${err && err.message ? err.message : err}`);
  process.exitCode = 1;
});