// smoke.mjs — two-client end-to-end smoke test (PLAN step 18 + round-flow step 8,
// extended by polish step 14: turn:end score/points + game:left username)
// Spawns the server with ROUND_ADVANCE_MS=3000 (round auto-advance in ~3s),
// plays one full timed game (6 correct guesses — turn 1 advances via BOTH
// round:next clicks, turns 2–5 via auto-advance, turn 6 is the final turn),
// then an unlimited game with a give-up word reveal + round:next advance +
// game:leave → game:left {username}, then checks the timer:set rate limit.
// Exits non-zero on any failure. Run: npm run smoke
//
// Order matters: the rate-limit ban blocks timer:set changes, so the
// unlimited game (which needs timer:set null on BOTH clients) runs BEFORE
// the rate-limit test.
//
// Events are captured by an ordered recorder (socket.onAny — v4 clients do
// not fire 'message') so events batched by socket.io (e.g. turn:end + the
// NEXT turn:start in one flush) can never be missed by listener timing.
//
// DUMP_FIXTURES=1 additionally writes client B's ordered server→client log to
// scripts/fixtures/sync-full.json ({name, payload} entries covering the full
// sync flow: pairing → turns → give-up → round:next → game:leave; doc 04
// §5.2). Captured ONCE, committed, never regenerated mid-port (PLAN rules).
// Assertions are unchanged with or without the flag.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { io } from 'socket.io-client';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const URL = 'http://localhost:3000';
const TURNS = 6;

let failures = 0;
let server = null;

function ok(cond, msg) {
  if (cond) {
    console.log(`ok - ${msg}`);
  } else {
    failures += 1;
    console.error(`FAIL - ${msg}`);
  }
}

/** Ordered capture of every server→client event on a socket. */
function record(socket) {
  const events = [];
  // Append-only mirror — never spliced by next(), never emptied by clear():
  // the DUMP_FIXTURES=1 fixture source (doc 04 §5.2). Same entry objects,
  // so the mirror stays ordered and complete regardless of consumption.
  const all = [];
  // NB: socket.io-client v4 does NOT fire 'message' for server events —
  // onAny is the only catch-all (verified empirically in step 18).
  socket.onAny((name, ...args) => {
    const entry = { name, payload: args[0] };
    events.push(entry);
    all.push(entry);
  });
  return {
    all,
    async next(event, ms = 8000) {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        const i = events.findIndex((e) => e.name === event);
        if (i >= 0) return events.splice(i, 1)[0].payload;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`timeout waiting for '${event}'`);
    },
    /** Drop captured events (e.g. between games, so stale copies can never
     *  be returned by next() after a new game starts). */
    clear() {
      events.length = 0;
    },
  };
}

/** DUMP_FIXTURES=1: write one socket's ordered server→client log as the
 *  sync-full fixture (doc 04 §5.2). Client B is the source: it is the socket
 *  that also receives game:left (the game:leave consequence), so its log
 *  covers the full sync flow end-to-end. Captured once, committed, never
 *  regenerated mid-port (PLAN rules). Coverage checks are additive and
 *  DUMP-only — the plain run's assertions are untouched. */
async function dumpSyncFixture(socketRec, label) {
  const dir = join(ROOT, 'scripts', 'fixtures');
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'sync-full.json');
  await writeFile(file, `${JSON.stringify(socketRec.all, null, 2)}\n`);
  const names = socketRec.all.map((e) => e.name);
  const count = (n) => names.filter((x) => x === n).length;
  ok(count('paired') >= 2, 'fixture: paired captured for both games');
  ok(count('turn:start') >= 8, 'fixture: turn:start captured for all 8 turns');
  ok(count('turn:end') >= 7, 'fixture: turn:end captured for all 7 rounds');
  ok(socketRec.all.some((e) => e.name === 'game:end'),
    'fixture: game:end present');
  ok(socketRec.all.some((e) => e.name === 'turn:end' && e.payload?.reason === 'giveup'),
    'fixture: give-up turn:end present');
  ok(socketRec.all.some((e) => e.name === 'game:left' && e.payload?.username === 'ann'),
    'fixture: game:left (game:leave consequence) present');
  console.log(`fixture: wrote scripts/fixtures/sync-full.json (${socketRec.all.length} events, client ${label})`);
}

/** Wait for the client-side 'connect' event (not a server message). */
function waitConnect(socket, ms = 8000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout waiting for connect')), ms);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function connect() {
  return io(URL, { transports: ['websocket'], reconnection: false });
}

async function waitForServerReady() {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${URL}/socket.io/socket.io.js`);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not become ready on :3000');
}

/** Pull both clients' turn:start copies; return word + guesser socket. */
async function nextTurn(recA, recB) {
  const [pa, pb] = await Promise.all([recA.next('turn:start'), recB.next('turn:start')]);
  const drawerPayload = pa.role === 'drawer' ? pa : pb;
  const drawerRec = pa.role === 'drawer' ? recA : recB;
  const guesserRec = pa.role === 'drawer' ? recB : recA;
  return { pa, pb, word: drawerPayload.word, drawerRec, guesserRec };
}

async function main() {
  // --- spawn server -------------------------------------------------------
  // ROUND_ADVANCE_MS=3000 → the round-end wait auto-advances in ~3s (default 60000).
  server = spawn('node', ['server/index.js'], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ROUND_ADVANCE_MS: '3000' },
  });
  let serverDied = false;
  server.on('exit', () => {
    serverDied = true;
  });
  const watchdog = setTimeout(() => {
    console.error('FAIL - global watchdog (90s)');
    cleanup(1);
  }, 90_000);

  try {
    await waitForServerReady();

    // --- connect + profile --------------------------------------------------
    const a = connect();
    const b = connect();
    await Promise.all([waitConnect(a), waitConnect(b)]);
    const recA = record(a);
    const recB = record(b);
    a.emit('profile:set', { username: 'ann', countryCode: 'ES' });
    b.emit('profile:set', { username: 'bob', countryCode: 'GB' });

    // --- game 1: timed quick match, 6 correct guesses -----------------------
    a.emit('match:quick');
    b.emit('match:quick');
    const [pairA, pairB] = await Promise.all([recA.next('paired'), recB.next('paired')]);
    ok(!!pairA?.you?.username && !!pairB?.you?.username, 'both clients received paired');
    ok(typeof pairA?.you?.flagUrl !== 'undefined', 'paired payload carries flagUrl (step 16b)');

    for (let turn = 1; turn <= TURNS; turn += 1) {
      const t = await nextTurn(recA, recB);
      // nextTurn consumed BOTH turn:start copies, so the previous turn's
      // turn:end broadcasts (emitted to both sockets before turn:start) are
      // already recorded — drop them so the guesser's next('turn:end') below
      // reads THIS turn's broadcast (step 8b: the guesser alternates).
      recA.clear();
      recB.clear();
      ok(!!t.word, `game 1 turn ${turn}: drawer received the word`);
      t.guesserRec === recB ? b.emit('game:guess', { text: t.word }) : a.emit('game:guess', { text: t.word });
      const end = await t.guesserRec.next('turn:end');
      ok(end?.guesserCorrect === true, `game 1 turn ${turn}: guess accepted (turn:end correct)`);
      if (turn === 1) {
        ok(end?.reason === 'correct', "game 1 turn 1: turn:end reason === 'correct'");
        ok(end?.final === false, 'game 1 turn 1: turn:end final === false');
        ok(Array.isArray(end.score) && end.score.length === 2 &&
          end.score.every((e) => typeof e?.points === 'number' && typeof e?.username === 'string'),
          'game 1 turn 1: turn:end score = [{username, points} × 2]');
        const guesser = end.score.find((e) => e?.username === end.guesserUsername);
        const other = end.score.find((e) => e?.username !== end.guesserUsername);
        ok(typeof guesser?.points === 'number' && guesser.points > 0,
          `game 1 turn 1: guesser entry points > 0 (got ${guesser?.points})`);
        ok(typeof other?.points === 'number' && other.points === 0,
          `game 1 turn 1: non-guesser entry points === 0 (got ${other?.points})`);
        // Both-click advance: vote immediately (beats the 3s auto-advance).
        // The next iteration's nextTurn() asserts the following turn:start.
        a.emit('round:next');
        b.emit('round:next');
      } else if (turn === TURNS) {
        ok(end?.final === true, `game 1 turn ${turn}: turn:end final === true`);
        // Turns 2–5 advanced via auto-advance (~3s each); turn 6 ends the game.
      }
    }
    const gameEnd = await recA.next('game:end');
    ok(gameEnd?.turnsPlayed === TURNS, `game:end after ${TURNS} turns (got ${gameEnd?.turnsPlayed})`);
    // Drop game-1 events: each recorder still holds the turn:end copies it
    // never consumed (the non-guesser side of every turn), which would be
    // returned by next('turn:end') in game 2.
    recA.clear();
    recB.clear();

    // --- game 2: unlimited (both prefs null) + give-up word reveal -----------
    a.emit('timer:set', { seconds: null });
    b.emit('timer:set', { seconds: null });
    a.emit('match:quick');
    b.emit('match:quick');
    await Promise.all([recA.next('paired'), recB.next('paired')]);
    const t2 = await nextTurn(recA, recB);
    ok(t2.pa.endsAt === null && t2.pb.endsAt === null, 'unlimited game: turn:start.endsAt === null on both');
    t2.drawerRec === recA ? a.emit('game:giveup') : b.emit('game:giveup');
    const [endA, endB] = await Promise.all([recA.next('turn:end'), recB.next('turn:end')]);
    ok(endA?.guesserCorrect === false && endB?.guesserCorrect === false,
      'give-up: turn:end guesserCorrect false on both');
    ok(endA?.word === t2.word && endB?.word === t2.word, 'give-up: word revealed to BOTH players');
    ok(endA?.reason === 'giveup' && endB?.reason === 'giveup',
      "give-up: turn:end reason === 'giveup' on both");
    ok(endA?.points === 0 && endB?.points === 0,
      'give-up: turn:end points === 0 on both (unlimited mode awards no points)');

    // Unlimited-mode round advance: both vote round:next → second turn:start.
    a.emit('round:next');
    b.emit('round:next');
    const t2b = await nextTurn(recA, recB);
    ok(!!t2b.word, 'game 2: second turn:start after both round:next votes');

    // game:leave (client A) → game:left to the remaining player (client B),
    // carrying the leaver's username (polish step 3 / assumption 1).
    a.emit('game:leave');
    const left = await recB.next('game:left');
    ok(left?.username === 'ann',
      `game:leave: game:left payload username === 'ann' (got ${left?.username})`);

    if (process.env.DUMP_FIXTURES === '1') {
      await dumpSyncFixture(recB, 'B');
    }

    // --- rate limit: 11 timer:set in one second → ban -----------------------
    for (let i = 0; i < 11; i += 1) {
      a.emit('timer:set', { seconds: 60 });
      await new Promise((r) => setTimeout(r, 10));
    }
    const err = await recA.next('timer:error', 3000);
    ok(typeof err?.remainingSeconds === 'number' && err.remainingSeconds > 0,
      `rate limit: timer:error with remainingSeconds > 0 (got ${err?.remainingSeconds})`);

    ok(!serverDied, 'server still running at the end');
    a.disconnect();
    b.disconnect();
  } catch (err) {
    failures += 1;
    console.error(`FAIL - unexpected: ${err?.message ?? err}`);
  } finally {
    clearTimeout(watchdog);
    cleanup(failures > 0 ? 1 : 0);
  }
}

function cleanup(code) {
  if (server && !server.killed) server.kill('SIGTERM');
  console.log(code === 0 ? 'SMOKE PASS' : 'SMOKE FAIL');
  process.exit(code);
}

main();