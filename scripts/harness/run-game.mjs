// run-game.mjs — headless game-module runner + deterministic fake clock.
//
// PLAN step 5 (draw-by react-port). Loads ANY game module (old public/js/game.js
// today, the step-12 adapter later) headless over a fixture log and records the
// full observable trace (doc 04 §5.3 golden-diff harness, side (a)). The trace is
// the input for step 6's goldens and step 13's stub-diff — BOTH MUST SHARE THIS
// EXACT CLOCK SCHEDULE, which is why it is documented here:
//
// FAKE CLOCK — DETERMINISTIC TICK SCHEDULE (shared by all runs):
//   * Virtual now() starts at T0 = (min numeric `endsAt`/`deadline` across ALL
//     fixture payloads) - CLOCK_LEAD_MS (30_000). Fixtures without any numeric
//     deadline fall back to EPOCH_FALLBACK (2026-01-01T00:00:00Z). The anchor is
//     a pure function of the fixture, so every run of the same fixture — old
//     side and new side — gets the identical clock.
//   * After EACH fixture event delivery the clock advances EVENT_STEP_MS (250ms,
//     one timer period), firing every due timer (intervals re-arm and may catch
//     up; timeouts are one-shot).
//   * After the LAST event the clock advances FINAL_SWEEP_STEPS × EVENT_STEP_MS
//     (20 × 250ms = 5s) to drain pending timers (e.g. a countdown expiring and
//     calling stopCountdown).
//   * Every timer firing appends {at, id, repeat} to the trace's `ticks` array
//     (`at` = virtual now at fire time, `id` = fake timer id, registration
//     order; deterministic across runs).
//
// FEED LINES — captured from the STUB MUTATION LOG, not a pushFeed hook:
//   game.js imports pushFeed from ui.js (an ESM live binding that cannot be
//   monkey-patched), and ui.js's writes land on stub elements anyway. The runner
//   wraps #feed's appendChild/removeChild to track every element ever appended
//   under #feed (pushFeed may trim old lines via removeChild), then collects
//   those elements' own mutation logs (seq-sorted) as the `feed` array.
//
// CHIP SEEDING: dom-stub seeds alice/bob chips at construction (harness
// setup, excluded from the trace — the global log is reset after createDomStub).
// When a fixture delivers `paired`, the runner re-seeds chips from
// payload.you.username / payload.opponent.username so turn:end winner marks
// (game.js:677, matched via chip.dataset.username) resolve against real names.
//
// onGameEnd mirrors main.js:114-119: a deliberate no-op (main.js:115-118);
// game.js:758 calls it on game:end, and the game:end event itself is already
// observable in `emitted`/`mutations`.
//
// Trace shape (fixed): { emitted, feed, mutations, focus, ctx, ticks }.
//   emitted[]   — {seq, name, payload} socket events the module EMITTED (the
//                 runner's own monotonic seq; payload null when undefined).
//   feed[]      — feed-line mutations (see above; stub seq).
//   mutations[] — the FULL global stub mutation log {seq, el, kind, prop, value}
//                 (includes focus/ctx rows; focus/ctx are filtered views of it).
//   focus[]     — {seq, el} for every kind==='focus' mutation.
//   ctx[]       — {seq, el, kind, prop, value} for kind==='ctx.call'/'ctx.set'.
//   ticks[]     — timer firings {at, id, repeat}.
//
// Usage:
//   node scripts/harness/run-game.mjs <game-module-path> <fixture-path> --out <trace-path>
// Example:
//   node scripts/harness/run-game.mjs public/js/game.js \
//     scripts/fixtures/sync-full.json --out /tmp/trace-sync.json

import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createDomStub } from './dom-stub.mjs';

// ---------------------------------------------------------------------------
// deterministic fake clock (schedule documented in the header above)
// ---------------------------------------------------------------------------

const EVENT_STEP_MS = 250; // virtual-ms advanced after each fixture event
const FINAL_SWEEP_STEPS = 20; // extra steps after the last event
const CLOCK_LEAD_MS = 30_000; // T0 sits this far before the earliest deadline
const EPOCH_FALLBACK = 1_767_225_600_000; // 2026-01-01T00:00:00Z

function createFakeClock(startNow) {
  let virtualNow = startNow;
  let nextId = 1;
  const timers = new Map(); // id -> {id, fn, period, next, repeat}
  const ticks = [];

  function now() {
    return virtualNow;
  }

  function arm(fn, ms, repeat) {
    const period = Math.max(1, Number(ms) || 0); // guards 0/NaN periods
    const id = nextId++;
    timers.set(id, { id, fn, period, next: virtualNow + period, repeat });
    return id;
  }

  const setIntervalFake = (fn, ms) => arm(fn, ms, true);
  const setTimeoutFake = (fn, ms) => arm(fn, ms, false);
  const clearFake = (id) => {
    timers.delete(id);
  };

  function advance(ms) {
    virtualNow += ms;
    // Fire every timer due at virtualNow, ordered by (due time, registration
    // id) so the firing order is deterministic. Intervals re-arm with catch-up
    // before the callback runs (a re-arm inside the callback must not re-fire).
    for (;;) {
      let due = null;
      for (const t of timers.values()) {
        if (t.next > virtualNow) continue;
        if (!due || t.next < due.next || (t.next === due.next && t.id < due.id)) {
          due = t;
        }
      }
      if (!due) break;
      if (due.repeat) {
        do {
          due.next += due.period;
        } while (due.next <= virtualNow);
      } else {
        timers.delete(due.id);
      }
      ticks.push({ at: virtualNow, id: due.id, repeat: due.repeat ? 'interval' : 'timeout' });
      due.fn(); // exceptions propagate — the runner fails loudly
    }
  }

  return { now, setInterval: setIntervalFake, setTimeout: setTimeoutFake, clearInterval: clearFake, clearTimeout: clearFake, advance, ticks };
}

// Smallest numeric deadline in the fixture log (keys `endsAt` / `deadline`,
// numeric values only — null means "unlimited" and is skipped).
function collectDeadlines(value, out) {
  if (Array.isArray(value)) {
    for (const v of value) collectDeadlines(v, out);
    return out;
  }
  if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      if ((key === 'endsAt' || key === 'deadline') && typeof v === 'number' && Number.isFinite(v)) {
        out.push(v);
      } else {
        collectDeadlines(v, out);
      }
    }
  }
  return out;
}

function anchorFromFixture(fixture) {
  const deadlines = collectDeadlines(fixture, []);
  if (deadlines.length === 0) return { t0: EPOCH_FALLBACK, anchored: false };
  return { t0: Math.min(...deadlines) - CLOCK_LEAD_MS, anchored: true };
}

// ---------------------------------------------------------------------------
// stub net shim — records emitted events, delivers fixture events in order
// ---------------------------------------------------------------------------

function createStubNet(trace) {
  const handlers = new Map(); // name -> [cb]
  let emitSeq = 0;
  return {
    on(name, cb) {
      if (typeof cb !== 'function') {
        throw new Error(`net.on("${String(name)}"): callback must be a function`);
      }
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(cb);
    },
    emit(name, payload) {
      trace.emitted.push({ seq: emitSeq++, name: String(name), payload: jsonSafe(payload) });
    },
    // Runner-internal: deliver one fixture event to registered callbacks,
    // in registration order, passing the payload EXACTLY as the fixture has
    // it (undefined stays undefined — game.js relies on `payload = {}`
    // default parameters, which only fire for undefined).
    _deliver(name, payload) {
      const cbs = handlers.get(name);
      if (!cbs) return 0;
      for (const cb of [...cbs]) cb(payload);
      return cbs.length;
    },
    _handlerNames() {
      return [...handlers.keys()];
    },
  };
}

// ---------------------------------------------------------------------------
// trace helpers
// ---------------------------------------------------------------------------

function jsonSafe(v) {
  if (v === undefined) return null;
  if (Array.isArray(v)) return v.map(jsonSafe);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = jsonSafe(val);
    return out;
  }
  return v;
}

// Wrap #feed's appendChild/removeChild so every element ever appended under
// #feed (pushFeed lines, including trimmed ones) is tracked; returns a
// function collecting their mutation logs, seq-sorted, as the feed array.
function trackFeed(stub) {
  const feedEl = stub.elements.get('feed');
  const touched = new Set([feedEl]);
  const touchTree = (el) => {
    if (!el || typeof el !== 'object') return;
    touched.add(el);
    for (const child of el.children ?? []) touchTree(child);
  };
  const origAppend = feedEl.appendChild;
  const origRemove = feedEl.removeChild;
  feedEl.appendChild = (child) => {
    touchTree(child);
    return origAppend(child);
  };
  feedEl.removeChild = (child) => {
    touchTree(child);
    return origRemove(child);
  };
  return () => {
    const entries = [];
    for (const el of touched) {
      for (const m of el.mutations) entries.push(m);
    }
    entries.sort((a, b) => a.seq - b.seq);
    return entries.map(jsonSafe);
  };
}

function reseedChipsFromPaired(stub, payload) {
  if (!payload || typeof payload !== 'object') return;
  const you = payload.you?.username;
  const opponent = payload.opponent?.username;
  if (you === undefined && opponent === undefined) return;
  stub.seedChips([
    { slot: 'you', username: you ?? '' },
    { slot: 'opponent', username: opponent ?? '' },
  ]);
}

// ---------------------------------------------------------------------------
// CLI + main
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const positional = [];
  let outPath = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out') {
      outPath = argv[++i];
      if (!outPath) throw new Error('--out requires a path');
    } else if (arg.startsWith('--')) {
      throw new Error(`unknown flag: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 2) {
    throw new Error('usage: node scripts/harness/run-game.mjs <game-module-path> <fixture-path> --out <trace-path>');
  }
  if (!outPath) throw new Error('missing --out <trace-path>');
  return { gamePath: positional[0], fixturePath: positional[1], outPath };
}

async function main() {
  const { gamePath, fixturePath, outPath } = parseArgs(process.argv.slice(2));

  const fixtureRaw = await readFile(resolve(fixturePath), 'utf8');
  const fixture = JSON.parse(fixtureRaw);
  if (!Array.isArray(fixture)) {
    throw new Error(`fixture ${fixturePath}: expected a JSON array of {name, payload}`);
  }

  const { t0, anchored } = anchorFromFixture(fixture);
  const clock = createFakeClock(t0);
  const trace = { emitted: [], feed: [], mutations: [], focus: [], ctx: [], ticks: [] };

  const stub = createDomStub();
  // The stub seeds alice/bob chips at construction; reset the global log so the
  // trace contains ONLY replay-time observations (per-element logs keep their
  // entries, but the trace reads the global log + #feed subtree only).
  stub.mutations = [];
  stub._seq = 0;

  const net = createStubNet(trace);
  const collectFeed = trackFeed(stub);

  // Patch the clock globals (Date.now + timer family) BEFORE importing the
  // module, and restore them in `finally` no matter what.
  const saved = {
    dateNow: Date.now,
    setInterval: globalThis.setInterval,
    setTimeout: globalThis.setTimeout,
    clearInterval: globalThis.clearInterval,
    clearTimeout: globalThis.clearTimeout,
  };
  Date.now = clock.now;
  globalThis.setInterval = clock.setInterval;
  globalThis.setTimeout = clock.setTimeout;
  globalThis.clearInterval = clock.clearInterval;
  globalThis.clearTimeout = clock.clearTimeout;

  let uninstall = null;
  try {
    uninstall = stub.install();

    const moduleUrl = pathToFileURL(resolve(gamePath)).href;
    const mod = await import(moduleUrl);
    if (typeof mod.initGame !== 'function') {
      throw new Error(`${gamePath}: no exported initGame(net, {onGameEnd}) found`);
    }

    // Mirrors main.js:114-119 — onGameEnd is a deliberate no-op (main.js:115-118).
    mod.initGame(net, { onGameEnd() {} });

    for (let i = 0; i < fixture.length; i++) {
      const event = fixture[i];
      if (!event || typeof event.name !== 'string') {
        throw new Error(`fixture[${i}]: expected {name, payload}, got ${JSON.stringify(event)}`);
      }
      if (event.name === 'paired') reseedChipsFromPaired(stub, event.payload);
      try {
        net._deliver(event.name, event.payload);
      } catch (err) {
        throw new Error(`fixture[${i}] "${event.name}" threw: ${err && err.stack ? err.stack : err}`);
      }
      clock.advance(EVENT_STEP_MS);
    }
    clock.advance(EVENT_STEP_MS * FINAL_SWEEP_STEPS);
  } finally {
    Date.now = saved.dateNow;
    globalThis.setInterval = saved.setInterval;
    globalThis.setTimeout = saved.setTimeout;
    globalThis.clearInterval = saved.clearInterval;
    globalThis.clearTimeout = saved.clearTimeout;
    if (uninstall) uninstall();
  }

  // Derive the filtered views from the global stub log.
  trace.mutations = stub.mutations.map(jsonSafe);
  trace.feed = collectFeed();
  trace.focus = trace.mutations
    .filter((m) => m.kind === 'focus')
    .map(({ seq, el }) => ({ seq, el }));
  trace.ctx = trace.mutations
    .filter((m) => m.kind === 'ctx.call' || m.kind === 'ctx.set')
    .map(({ seq, el, kind, prop, value }) => ({ seq, el, kind, prop, value }));
  trace.ticks = clock.ticks;

  await mkdir(dirname(resolve(outPath)), { recursive: true });
  await writeFile(resolve(outPath), JSON.stringify(trace, null, 2) + '\n', 'utf8');

  console.log(
    `run-game: ${gamePath} + ${fixturePath} → ${outPath}\n` +
      `  clock: T0=${t0}${anchored ? ' (fixture-anchored)' : ' (fallback epoch)'}, ` +
      `step=${EVENT_STEP_MS}ms/event, sweep=${FINAL_SWEEP_STEPS} steps\n` +
      `  net handlers: [${net._handlerNames().join(', ')}]\n` +
      `  emitted: ${trace.emitted.length}  feed: ${trace.feed.length}  ` +
      `mutations: ${trace.mutations.length}  focus: ${trace.focus.length}  ` +
      `ctx: ${trace.ctx.length}  ticks: ${trace.ticks.length}`,
  );
}

main().catch((err) => {
  console.error(`run-game: FAILED — ${err && err.message ? err.message : err}`);
  process.exitCode = 1;
});