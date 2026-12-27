/**
 * scripts/harness/core-tests.mjs — table-driven core test suite
 * (PLAN-react-port step 11; doc 04 §5.4 snapshot-transition matrix).
 *
 * Plain node:assert, NO framework (A6). Every row of TABLE is
 * { name, steps, expected, check }:
 *   - steps:  ordered [{ev, payload}] inbound events and/or
 *             [{act, args}] guarded-action calls, fed through the ONE
 *             createGameCore surface (handle + the 8 actions);
 *   - expected: subset match against getState()'s deep-frozen snapshot
 *             (gate enum + the five derived flags per doc 04 §3.5:219-223);
 *   - check(h, snap): port-side assertions — emitted socket events, feed
 *             lines, focus calls, renderSegments calls (array = replay,
 *             null = canvas wipe).
 *
 * Parent rulings honored:
 *   R1 — fixtures are server→client ONLY; pure-inbound replay gives
 *        emitted:0 STRUCTURALLY (reduce.js never emits — the only inbound
 *        side effects are the feed/focus/renderSegments ports). Inbound
 *        rows assert observable SNAPSHOT transitions instead; action-guard
 *        emission is asserted via the recording emit port (T27–T40).
 *        T41 proves the structural zero-emit property over a full inbound
 *        flow.
 *   R2 — endStroke DOES NOT EMIT (frozen wire game.js:131-136): T39's
 *        stroke chain emits exactly twice (begin + move); endStroke is
 *        silent and clears drawing/lastPoint, so the post-end moveStroke
 *        is gated too.
 *
 * Payload shapes follow the frozen wire contract as documented in
 * reduce.js/actions.js's handler comments (game.js line citations).
 * Fixtures are NOT loaded — every scenario is synthetic.
 */

import assert from 'node:assert/strict';
import { createGameCore } from '../../shared/game-core/index.js';

// ---------------------------------------------------------------------------
// Harness — recording ports over a deterministic fake clock (now = 1000).
// ---------------------------------------------------------------------------

function makeHarness() {
  const emits = [];   // [{name, payload}] — the core's ONLY outbound channel
  const feeds = [];   // feed port lines
  const focuses = []; // focusGuessInput calls (risk 2)
  const renders = []; // renderSegments calls: null = wipe, array = replay
  let clock = 1000;
  const core = createGameCore({
    emit: (name, payload) => emits.push({ name, payload }),
    feed: (text) => feeds.push(text),
    focusGuessInput: () => focuses.push(clock),
    renderSegments: (segs) => renders.push(segs),
    now: () => clock,
  });
  return { core, emits, feeds, focuses, renders };
}

/** Step constructors for the table. */
const ev = (event, payload) => ({ ev: event, payload });
const act = (name, ...args) => ({ act: name, args });

/** Synthetic recording segments (wire shape {x, y, last, color, size}). */
const SEGMENTS = [
  { x: 10, y: 20, last: null, color: '#123456', size: 3 },
  { x: 11, y: 21, last: { x: 10, y: 20 }, color: '#123456', size: 3 },
  { x: 12, y: 22, last: { x: 11, y: 21 }, color: '#123456', size: 3 },
];

// Shorthand step sequences used by several rows.
const PAIRED_SYNC = ev('paired', { mode: 'sync', opponent: { username: 'bob' } });
const PAIRED_ASYNC = ev('paired', { mode: 'async', opponent: { username: 'bob' } });
const SEAL_NOTIFY = ev('room:updated', {
  phase: 'guessing', guessStarted: false, endsAt: null, segments: SEGMENTS, round: 1,
});
const START_ACK = ev('room:updated', { guessStarted: true, endsAt: 31000, round: 1 });
const WAITING_NOTE = "Waiting for bob's drawing…";
const SEAL_NOTE = 'Drawing sealed — waiting for guesser to start';

/**
 * Subset-match a snapshot against the row's `expected` — deep equality per
 * key (nested deadline/async/banner/players compared whole).
 */
function assertSubset(actual, expected, label) {
  for (const [key, want] of Object.entries(expected)) {
    assert.deepEqual(actual[key], want, `${label}: snapshot.${key}`);
  }
}

function runRow(row) {
  const h = makeHarness();
  for (const step of row.steps) {
    if (step.ev !== undefined) h.core.handle(step.ev, step.payload);
    else if (step.act !== undefined) h.core[step.act](...(step.args ?? []));
    else throw new Error(`row "${row.name}": unknown step shape`);
  }
  const snap = h.core.getState();
  if (row.expected) assertSubset(snap, row.expected, row.name);
  if (row.check) row.check(h, snap);
}

// ---------------------------------------------------------------------------
// TABLE — doc 04 §5.4 matrix.
// ---------------------------------------------------------------------------

const TABLE = [
  // -- turn:start: drawer vs guesser, sync (fresh) --------------------------
  {
    name: 'turn:start sync drawer fresh — word set, giveup visible, no focus',
    steps: [
      PAIRED_SYNC,
      ev('turn:start', { role: 'drawer', word: 'cat', round: 1 }),
    ],
    expected: {
      status: 'in-round', mode: 'sync', role: 'drawer', round: 1, word: 'cat',
      async: null, gate: 'none',
      deadline: { endsAt: null, startedAt: null },
      locallySealed: false, paused: false, banner: null,
      nextRoundVotePending: false, players: [], winnerUsername: null, turnToken: 1,
      showStartRoundBtn: false, showSubmitBtn: false, guessInputEnabled: false,
      guessFormVisible: false, showGiveup: true,
    },
    check: (h) => {
      assert.deepEqual(h.renders, [null], 'canvas wipe on turn:start');
      assert.equal(h.focuses.length, 0, 'drawer gets no guesser focus');
      assert.equal(h.feeds.length, 0);
    },
  },
  {
    name: 'turn:start sync guesser fresh — form visible, focus called, word hidden',
    steps: [PAIRED_SYNC, ev('turn:start', { role: 'guesser', round: 1 })],
    expected: {
      role: 'guesser', word: null, gate: 'none', async: null,
      deadline: { endsAt: null, startedAt: null }, status: 'in-round', turnToken: 1,
      showStartRoundBtn: false, showSubmitBtn: false, guessInputEnabled: true,
      guessFormVisible: true, showGiveup: false,
    },
    check: (h) => {
      assert.deepEqual(h.renders, [null]);
      assert.equal(h.focuses.length, 1, 'guesser focus (risk 2)');
      assert.equal(h.feeds.length, 0, 'sync games never get the async waiting note');
    },
  },
  {
    name: 'turn:start sync guesser with deadline — countdown as data',
    steps: [PAIRED_SYNC, ev('turn:start', { role: 'guesser', round: 1, endsAt: 61000 })],
    expected: {
      deadline: { endsAt: 61000, startedAt: 1000 },
      guessInputEnabled: true, gate: 'none',
    },
  },

  // -- turn:start: async (fresh round 1, both signals kept — risk 5) --------
  {
    name: 'turn:start async drawer round 1 fresh — gate drawing, submit visible',
    steps: [
      PAIRED_ASYNC,
      ev('turn:start', { role: 'drawer', word: 'dog', round: 1 }),
    ],
    expected: {
      mode: 'async', role: 'drawer', word: 'dog', round: 1,
      gate: 'drawing',
      async: { phase: 'drawing', guessStarted: false, endsAt: null },
      deadline: { endsAt: null, startedAt: null },
      showSubmitBtn: true, showGiveup: true, turnToken: 1,
    },
    check: (h) => {
      assert.deepEqual(h.renders, [null]);
      assert.equal(h.feeds.length, 0, 'waiting note is guesser-only');
    },
  },
  {
    name: 'turn:start async guesser round 1 fresh — gate drawing, waiting note',
    steps: [PAIRED_ASYNC, ev('turn:start', { role: 'guesser', round: 1 })],
    expected: {
      role: 'guesser', word: null, gate: 'drawing',
      async: { phase: 'drawing', guessStarted: false, endsAt: null },
      showStartRoundBtn: false, guessInputEnabled: true, guessFormVisible: true,
      turnToken: 1,
    },
    check: (h) => {
      assert.deepEqual(h.feeds, [WAITING_NOTE]);
      assert.equal(h.focuses.length, 1);
      assert.deepEqual(h.renders, [null]);
    },
  },

  // -- turn:start: seat swap (async round 2) --------------------------------
  {
    name: 'turn:start async seat swap round 2 — async reset, token bump, gate recomputed AFTER role (15d)',
    steps: [
      PAIRED_ASYNC,
      ev('turn:start', { role: 'drawer', word: 'dog', round: 1 }),
      ev('turn:start', { role: 'guesser', round: 2 }),
    ],
    expected: {
      role: 'guesser', word: null, round: 2, turnToken: 2,
      gate: 'drawing',
      async: { phase: 'drawing', guessStarted: false, endsAt: null },
      showSubmitBtn: false, showStartRoundBtn: false, guessInputEnabled: true,
      winnerUsername: null, banner: null,
    },
    check: (h) => {
      assert.deepEqual(h.feeds, [WAITING_NOTE], 'only round 2 (guesser) feeds the waiting note');
      assert.equal(h.focuses.length, 1, 'only the guesser turn focuses');
      assert.deepEqual(h.renders, [null, null], 'wipe per turn');
    },
  },
  {
    name: 'turn:start supersedes a SEALED-NOT-STARTED round — seat swap to drawer resets guessStarted, gate, token',
    steps: [
      PAIRED_ASYNC,
      ev('turn:start', { role: 'guesser', round: 1 }),
      SEAL_NOTIFY,
      ev('turn:start', { role: 'drawer', round: 2, word: 'owl' }),
    ],
    expected: {
      role: 'drawer', word: 'owl', round: 2, turnToken: 2,
      gate: 'drawing',
      async: { phase: 'drawing', guessStarted: false, endsAt: null },
      showSubmitBtn: true, locallySealed: false, guessInputEnabled: false,
    },
    check: (h) => {
      // Only the two turn:start wipes — the sealed round's stash was never
      // acked, so it was never rendered either.
      assert.deepEqual(h.renders, [null, null]);
      assert.deepEqual(h.feeds, [WAITING_NOTE]);
      assert.equal(h.focuses.length, 1);
    },
  },
  {
    name: 'superseded stash cleared by turn:start (16a) — the NEXT round ack never replays the old segments',
    steps: [
      PAIRED_ASYNC,
      ev('turn:start', { role: 'guesser', round: 1 }),
      SEAL_NOTIFY,
      ev('turn:start', { role: 'drawer', round: 2, word: 'owl' }),
      ev('room:updated', { guessStarted: true, endsAt: 31000, round: 2 }),
    ],
    expected: {
      role: 'drawer', round: 2, gate: 'drawing',
      async: { phase: 'drawing', guessStarted: true, endsAt: 31000 },
      // asyncPhase is 'drawing' after the reset, so the guessing countdown
      // branch never fires — the deadline stays stopped.
      deadline: { endsAt: null, startedAt: null },
    },
    check: (h) => {
      // turn:start's async reset nulled pendingReplaySegments, so the ack's
      // replay branch finds nothing: still only the two wipes.
      assert.deepEqual(h.renders, [null, null], 'superseded round segments must not leak into the next ack');
    },
  },

  // -- seal notify + startRound ack (two-phase commit, doc 04 §3.2) ---------
  {
    name: 'seal notify — segments STASHED (no render), gate sealed-not-started, Start-round button',
    steps: [PAIRED_ASYNC, ev('turn:start', { role: 'guesser', round: 1 }), SEAL_NOTIFY],
    expected: {
      gate: 'sealed-not-started',
      async: { phase: 'guessing', guessStarted: false, endsAt: null },
      deadline: { endsAt: null, startedAt: null },
      showStartRoundBtn: true, guessInputEnabled: false, guessFormVisible: true,
      showGiveup: false,
    },
    check: (h) => {
      assert.deepEqual(h.renders, [null], 'stashed, NOT rendered (two-phase commit)');
      assert.deepEqual(h.feeds, [WAITING_NOTE], 'no feed while not started');
    },
  },
  {
    name: 'startRound ack — stash replayed ONCE through the renderer, then cleared; gate guessing + countdown',
    steps: [
      PAIRED_ASYNC, ev('turn:start', { role: 'guesser', round: 1 }), SEAL_NOTIFY, START_ACK,
      // Defensive second ack WITHOUT segments: the stash must be cleared,
      // so no re-replay happens.
      ev('room:updated', { guessStarted: true, endsAt: 32000, round: 1 }),
    ],
    expected: {
      gate: 'guessing',
      async: { phase: 'guessing', guessStarted: true, endsAt: 32000 },
      deadline: { endsAt: 32000, startedAt: 1000 },
      showStartRoundBtn: false, guessInputEnabled: true,
    },
    check: (h) => {
      assert.equal(h.renders.length, 2, 'wipe + exactly one replay');
      assert.deepEqual(h.renders[1], SEGMENTS);
      assert.ok(h.feeds.includes('Round started — guess!'));
    },
  },
  {
    name: 'room:updated drawerNotify — feed only, no state change (step 18b)',
    steps: [
      PAIRED_ASYNC, ev('turn:start', { role: 'guesser', round: 1 }),
      ev('room:updated', { drawerNotify: true, username: 'bob' }),
    ],
    expected: { gate: 'drawing', async: { phase: 'drawing', guessStarted: false, endsAt: null } },
    check: (h) => {
      assert.deepEqual(h.feeds, [WAITING_NOTE, 'bob is guessing…']);
      assert.deepEqual(h.renders, [null]);
    },
  },

  // -- room:snapshot variants (doc 04 §5.4) ---------------------------------
  {
    name: 'snapshot guessingNotStarted — segments STASHED, not rendered; gate sealed-not-started',
    steps: [
      PAIRED_ASYNC, ev('turn:start', { role: 'guesser', round: 1 }),
      ev('room:snapshot', { mode: 'async', phase: 'guessing', role: 'guesser', round: 1, segments: SEGMENTS }),
    ],
    expected: {
      mode: 'async', gate: 'sealed-not-started',
      async: { phase: 'guessing', guessStarted: false, endsAt: null },
      showStartRoundBtn: true, guessInputEnabled: false, locallySealed: false,
    },
    check: (h) => {
      assert.deepEqual(h.renders, [null], 'stash — the guesser only gets the Start-round button');
      assert.deepEqual(h.feeds, [WAITING_NOTE, 'Your turn — watch and guess.']);
    },
  },
  {
    name: 'snapshot guesser mid-guess — immediate replay + countdown + Guess-time feed',
    steps: [
      PAIRED_ASYNC, ev('turn:start', { role: 'guesser', round: 1 }),
      ev('room:snapshot', {
        mode: 'async', phase: 'guessing', guessStarted: true, endsAt: 45000,
        role: 'guesser', round: 1, segments: SEGMENTS,
      }),
    ],
    expected: {
      gate: 'guessing',
      async: { phase: 'guessing', guessStarted: true, endsAt: 45000 },
      deadline: { endsAt: 45000, startedAt: 1000 },
      showStartRoundBtn: false, guessInputEnabled: true,
    },
    check: (h) => {
      assert.equal(h.renders.length, 2);
      assert.deepEqual(h.renders[1], SEGMENTS, 'immediate replay through the SAME renderer');
      assert.ok(h.feeds.includes('Guess time: 44s.'));
    },
  },
  {
    name: 'snapshot drawer resume — immediate replay, word restored, countdown under preserved deadline',
    steps: [
      PAIRED_ASYNC, ev('turn:start', { role: 'drawer', word: 'fox', round: 1 }),
      ev('room:snapshot', {
        mode: 'async', phase: 'drawing', role: 'drawer', word: 'fox', round: 1,
        segments: SEGMENTS, endsAt: 50000,
      }),
    ],
    expected: {
      gate: 'drawing', role: 'drawer', word: 'fox',
      async: { phase: 'drawing', guessStarted: false, endsAt: 50000 },
      deadline: { endsAt: 50000, startedAt: 1000 }, showSubmitBtn: true,
    },
    check: (h) => {
      assert.equal(h.renders.length, 2);
      assert.deepEqual(h.renders[1], SEGMENTS);
      assert.equal(h.feeds.length, 0, 'drawer resume feeds nothing');
    },
  },
  {
    name: 'snapshot guesser while drawer still drawing — replay + watch note',
    steps: [
      PAIRED_ASYNC, ev('turn:start', { role: 'guesser', round: 1 }),
      ev('room:snapshot', {
        mode: 'async', phase: 'drawing', role: 'guesser', round: 1,
        segments: SEGMENTS, endsAt: 50000,
      }),
    ],
    expected: {
      gate: 'drawing', role: 'guesser', word: null,
      deadline: { endsAt: 50000, startedAt: 1000 }, guessInputEnabled: true,
    },
    check: (h) => {
      assert.equal(h.renders.length, 2);
      assert.deepEqual(h.renders[1], SEGMENTS);
      assert.deepEqual(h.feeds, [WAITING_NOTE, 'Drawing in progress — watch the canvas.']);
    },
  },

  // -- locallySealed hard gate (doc 04 §3.4 item 2) -------------------------
  {
    name: 'submitDrawing — emits game:submit ONCE + step-18a side effects (deadline nulled, feed note, locallySealed)',
    steps: [
      PAIRED_ASYNC,
      ev('turn:start', { role: 'drawer', word: 'fox', round: 1, endsAt: 60000 }),
      act('submitDrawing'),
    ],
    expected: {
      locallySealed: true, gate: 'drawing', showSubmitBtn: true,
      deadline: { endsAt: null, startedAt: null },
      async: { phase: 'drawing', guessStarted: false, endsAt: null },
    },
    check: (h) => {
      assert.deepEqual(h.emits, [{ name: 'game:submit', payload: undefined }]);
      assert.ok(h.feeds.includes(SEAL_NOTE));
    },
  },
  {
    name: 'room:snapshot clears locallySealed and restores the countdown',
    steps: [
      PAIRED_ASYNC,
      ev('turn:start', { role: 'drawer', word: 'fox', round: 1, endsAt: 60000 }),
      act('submitDrawing'),
      ev('room:snapshot', {
        mode: 'async', phase: 'drawing', role: 'drawer', round: 1,
        segments: SEGMENTS, endsAt: 60000,
      }),
    ],
    expected: {
      locallySealed: false, gate: 'drawing',
      deadline: { endsAt: 60000, startedAt: 1000 }, showSubmitBtn: true,
    },
    check: (h) => {
      assert.equal(h.renders.length, 2);
      assert.deepEqual(h.renders[1], SEGMENTS);
      assert.deepEqual(h.feeds, [SEAL_NOTE], 'snapshot drawer path feeds nothing');
    },
  },
  {
    name: 'turn:start clears locallySealed (targeted supersede)',
    steps: [
      PAIRED_ASYNC,
      ev('turn:start', { role: 'drawer', word: 'fox', round: 1, endsAt: 60000 }),
      act('submitDrawing'),
      ev('turn:start', { role: 'drawer', word: 'owl', round: 2 }),
    ],
    expected: {
      locallySealed: false, gate: 'drawing', showSubmitBtn: true,
      round: 2, turnToken: 2, word: 'owl',
    },
    check: (h) => {
      assert.deepEqual(h.emits, [{ name: 'game:submit', payload: undefined }],
        'the superseding turn:start emits nothing itself');
    },
  },

  // -- pause / resume (both game:resumed branches, doc 04 §5.4) -------------
  {
    name: 'room:paused — paused flag, countdown data cleared, guess input disabled',
    steps: [
      PAIRED_SYNC,
      ev('turn:start', { role: 'guesser', round: 1, endsAt: 60000 }),
      ev('room:paused', { username: 'bob' }),
    ],
    expected: {
      paused: true, status: 'paused',
      deadline: { endsAt: null, startedAt: null },
      guessInputEnabled: false, guessFormVisible: true, showGiveup: false,
    },
    check: (h) => {
      assert.deepEqual(h.feeds, ['Paused — bob disconnected…']);
    },
  },
  {
    name: 'game:resumed WAITING branch — paused cleared, no countdown, banner survives, round untouched',
    steps: [
      PAIRED_SYNC,
      ev('turn:start', { role: 'guesser', round: 1, endsAt: 60000 }),
      ev('room:paused', { username: 'bob' }),
      ev('game:resumed', { waiting: true, round: 2 }),
    ],
    expected: {
      paused: false, status: 'in-round',
      deadline: { endsAt: null, startedAt: null },
      round: 1, // the waiting branch returns BEFORE the round restore
      guessInputEnabled: true,
    },
    check: (h) => {
      assert.ok(h.feeds.includes('Resumed — waiting for the next round.'));
    },
  },
  {
    name: 'game:resumed MID-GAME (drawer, unlimited) — word restored, canvas replayed, giveup back',
    steps: [
      PAIRED_SYNC,
      ev('turn:start', { role: 'drawer', word: 'owl', round: 1 }),
      ev('room:paused', { username: 'bob' }),
      ev('game:resumed', { round: 1, word: 'owl', segments: SEGMENTS }),
    ],
    expected: {
      paused: false, status: 'in-round', word: 'owl',
      deadline: { endsAt: null, startedAt: null },
      showGiveup: true, guessInputEnabled: false,
    },
    check: (h) => {
      assert.equal(h.renders.length, 2);
      assert.deepEqual(h.renders[1], SEGMENTS, 'cumulative recording replayed');
      assert.ok(h.feeds.includes('Resumed — game on.'));
    },
  },
  {
    name: 'game:resumed MID-GAME (guesser) — word secrecy: payload word never read; countdown restored',
    steps: [
      PAIRED_SYNC,
      ev('turn:start', { role: 'guesser', round: 1, endsAt: 60000 }),
      ev('room:paused', { username: 'bob' }),
      ev('game:resumed', { round: 1, word: 'owl', endsAt: 70000, segments: SEGMENTS }),
    ],
    expected: {
      paused: false, status: 'in-round', word: null,
      deadline: { endsAt: 70000, startedAt: 1000 },
      guessInputEnabled: true, guessFormVisible: true,
    },
    check: (h) => {
      assert.equal(h.renders.length, 2);
    },
  },

  // -- turn:end final / non-final / tie (doc 04 §5.4) ------------------------
  {
    name: 'turn:end non-final guesser-correct — round banner + winner marking + roster upsert',
    steps: [
      PAIRED_SYNC,
      ev('turn:start', { role: 'guesser', round: 1, endsAt: 60000 }),
      ev('turn:end', {
        guesserCorrect: true, guesserUsername: 'alice', word: 'cat', points: 2,
        score: [{ username: 'alice', points: 2 }, { username: 'bob', points: 1 }],
      }),
    ],
    expected: {
      status: 'in-round', word: null,
      deadline: { endsAt: null, startedAt: null },
      winnerUsername: 'alice',
      players: [{ username: 'alice', score: 2 }, { username: 'bob', score: 1 }],
      guessInputEnabled: true,
    },
    check: (h, snap) => {
      assert.equal(snap.banner.kind, 'round');
      assert.equal(snap.banner.winnerUsername, 'alice');
      assert.ok(snap.banner.text.includes('Round won — alice guessed it! +2 pts'), snap.banner.text);
      assert.ok(snap.banner.text.includes('Score: alice 2 – bob 1'), snap.banner.text);
      assert.ok(h.feeds.includes('alice guessed it! ✅'));
      assert.ok(h.feeds.includes('The word was: cat'));
    },
  },
  {
    name: 'turn:end non-final timeout — lost banner, no winner marking',
    steps: [
      PAIRED_SYNC,
      ev('turn:start', { role: 'guesser', round: 1, endsAt: 60000 }),
      ev('turn:end', {
        guesserCorrect: false, reason: 'timeout', word: 'cat',
        score: [{ username: 'alice', points: 2 }, { username: 'bob', points: 1 }],
      }),
    ],
    expected: {
      winnerUsername: null,
      players: [{ username: 'alice', score: 2 }, { username: 'bob', score: 1 }],
    },
    check: (h, snap) => {
      assert.equal(snap.banner.kind, 'round');
      assert.equal(snap.banner.winnerUsername, null);
      assert.ok(snap.banner.text.includes('Round lost — time ran out!'), snap.banner.text);
      assert.ok(snap.banner.text.includes('Score: alice 2 – bob 1'), snap.banner.text);
      assert.ok(h.feeds.includes('No one guessed it this turn.'));
      assert.ok(h.feeds.includes('The word was: cat'));
    },
  },
  {
    name: 'turn:end FINAL win — final banner, winner marking, game-over status',
    steps: [
      PAIRED_SYNC,
      ev('turn:start', { role: 'guesser', round: 1, endsAt: 60000 }),
      ev('turn:end', {
        final: true, guesserCorrect: true, word: 'cat', points: 2,
        score: [{ username: 'alice', points: 5 }, { username: 'bob', points: 3 }],
      }),
    ],
    expected: {
      status: 'game-over', winnerUsername: 'alice',
    },
    check: (h, snap) => {
      assert.equal(snap.banner.kind, 'final');
      assert.equal(snap.banner.winnerUsername, 'alice');
      assert.ok(snap.banner.text.includes('Game over'), snap.banner.text);
      assert.ok(snap.banner.text.includes('Final: alice 5 – bob 3'), snap.banner.text);
    },
  },
  {
    name: 'turn:end FINAL tie — no winner marking, tie text',
    steps: [
      PAIRED_SYNC,
      ev('turn:start', { role: 'guesser', round: 1, endsAt: 60000 }),
      ev('turn:end', {
        final: true,
        score: [{ username: 'alice', points: 4 }, { username: 'bob', points: 4 }],
      }),
    ],
    expected: {
      status: 'game-over', winnerUsername: null,
    },
    check: (h, snap) => {
      assert.equal(snap.banner.kind, 'final');
      assert.equal(snap.banner.winnerUsername, null);
      assert.ok(snap.banner.text.includes("it's a tie: 4 – 4!"), snap.banner.text);
    },
  },

  // -- game:end (doc 04 §5.4) ------------------------------------------------
  {
    name: 'game:end — full reset, final banner SURVIVES until Home (polish step 7)',
    steps: [
      PAIRED_SYNC,
      ev('turn:start', { role: 'guesser', round: 1, endsAt: 60000 }),
      ev('turn:end', {
        final: true, guesserCorrect: true,
        score: [{ username: 'alice', points: 5 }, { username: 'bob', points: 3 }],
      }),
      ev('game:end', { turnsPlayed: 4 }),
    ],
    expected: {
      status: 'game-over', role: null, word: null, gate: 'none', async: null,
      deadline: { endsAt: null, startedAt: null },
      showGiveup: false,
      // NOTE: guessInputEnabled stays TRUE by the verbatim §3.5 formula
      // (role!=='drawer' — role is null after game:end); the view gates the
      // whole form on role/status, the core never latches it (risk 4).
    },
    check: (h, snap) => {
      // polish step 7: the final-score banner is NOT cleared by game:end.
      assert.equal(snap.banner.kind, 'final');
      assert.equal(snap.banner.winnerUsername, 'alice');
      assert.ok(h.feeds.includes('Game over — 4 turns played.'));
    },
  },
  {
    name: 'game:end clears async state (resetAsyncState) from a sealed round',
    steps: [
      PAIRED_ASYNC, ev('turn:start', { role: 'guesser', round: 1 }), SEAL_NOTIFY,
      ev('game:end', { turnsPlayed: 2 }),
    ],
    expected: {
      status: 'game-over', role: null, word: null,
      async: null, gate: 'none', locallySealed: false,
    },
    check: (h) => {
      assert.ok(h.feeds.includes('Game over — 2 turns played.'));
    },
  },

  // -- action guards: every action is a strict no-op when its guard fails ---
  // (doc 04 §5.4: mirroring game.js:176, 216, 248, 283-284; R1: asserted via
  // the recording emit port.)
  {
    name: 'startRound guard — sync guesser (gate none): no-op',
    steps: [PAIRED_SYNC, ev('turn:start', { role: 'guesser', round: 1 }), act('startRound')],
    expected: { gate: 'none', showStartRoundBtn: false },
    check: (h) => assert.equal(h.emits.length, 0),
  },
  {
    name: 'startRound passes — guesser sealed-not-started: emits game:startRound once',
    steps: [PAIRED_ASYNC, ev('turn:start', { role: 'guesser', round: 1 }), SEAL_NOTIFY, act('startRound')],
    expected: { gate: 'sealed-not-started', showStartRoundBtn: true },
    check: (h) => assert.deepEqual(h.emits, [{ name: 'game:startRound', payload: undefined }]),
  },
  {
    name: 'submitDrawing guard — guesser: no-op',
    steps: [PAIRED_ASYNC, ev('turn:start', { role: 'guesser', round: 1 }), act('submitDrawing')],
    expected: { showSubmitBtn: false, locallySealed: false },
    check: (h) => assert.equal(h.emits.length, 0),
  },
  {
    name: 'submitDrawing guard — sync drawer (gate none, belt-and-braces role/phase): no-op',
    steps: [
      PAIRED_SYNC, ev('turn:start', { role: 'drawer', word: 'cat', round: 1 }),
      act('submitDrawing'),
    ],
    expected: { showSubmitBtn: false, locallySealed: false, gate: 'none' },
    check: (h) => assert.equal(h.emits.length, 0),
  },
  {
    name: 'sendGuess guard — sealed-not-started async (D-4 second lock): no-op',
    steps: [
      PAIRED_ASYNC, ev('turn:start', { role: 'guesser', round: 1 }), SEAL_NOTIFY,
      act('sendGuess', 'cat'),
    ],
    expected: { gate: 'sealed-not-started', guessInputEnabled: false },
    check: (h) => assert.equal(h.emits.length, 0),
  },
  {
    name: 'sendGuess guard — empty/whitespace text: no-op',
    steps: [PAIRED_SYNC, ev('turn:start', { role: 'guesser', round: 1 }), act('sendGuess', '   ')],
    check: (h) => assert.equal(h.emits.length, 0),
  },
  {
    name: 'sendGuess passes — emits normalized (trim + lowercase) text',
    steps: [PAIRED_SYNC, ev('turn:start', { role: 'guesser', round: 1 }), act('sendGuess', '  CAT  ')],
    check: (h) => assert.deepEqual(h.emits, [{ name: 'game:guess', payload: { text: 'cat' } }]),
  },
  {
    name: 'giveUp guard — guesser: no-op',
    steps: [PAIRED_SYNC, ev('turn:start', { role: 'guesser', round: 1 }), act('giveUp')],
    check: (h) => assert.equal(h.emits.length, 0),
  },
  {
    name: 'giveUp guard — timed drawer (turnEndsAt set): no-op',
    steps: [
      PAIRED_SYNC, ev('turn:start', { role: 'drawer', word: 'cat', round: 1, endsAt: 60000 }),
      act('giveUp'),
    ],
    expected: { showGiveup: false },
    check: (h) => assert.equal(h.emits.length, 0),
  },
  {
    name: 'giveUp passes — unlimited drawer: emits game:giveup once',
    steps: [
      PAIRED_SYNC, ev('turn:start', { role: 'drawer', word: 'cat', round: 1 }),
      act('giveUp'),
    ],
    expected: { showGiveup: true },
    check: (h) => assert.deepEqual(h.emits, [{ name: 'game:giveup', payload: undefined }]),
  },
  {
    name: 'voteNextRound — emits round:next ONCE (pending vote is a strict no-op), cleared by next turn:start',
    steps: [
      PAIRED_SYNC,
      ev('turn:start', { role: 'guesser', round: 1, endsAt: 60000 }),
      ev('turn:end', {
        guesserCorrect: false, reason: 'timeout', word: 'cat',
        score: [{ username: 'alice', points: 0 }, { username: 'bob', points: 0 }],
      }),
      act('voteNextRound'),
      act('voteNextRound'),
      ev('turn:start', { role: 'guesser', round: 2 }),
    ],
    expected: {
      nextRoundVotePending: false, turnToken: 2, status: 'in-round',
      banner: null,
    },
    check: (h) => assert.deepEqual(h.emits, [{ name: 'round:next', payload: undefined }]),
  },
  {
    name: 'begin/moveStroke guard — guesser (role-guarded): no-op',
    steps: [
      PAIRED_SYNC, ev('turn:start', { role: 'guesser', round: 1 }),
      act('beginStroke', { x: 1, y: 2, color: '#000', size: 1 }),
      act('moveStroke', { x: 3, y: 4, color: '#000', size: 1 }),
    ],
    check: (h) => assert.equal(h.emits.length, 0),
  },
  {
    name: 'stroke chain — drawer: begin emits last:null, move chains last=lastPoint, endStroke SILENT (R2), post-end move gated',
    steps: [
      PAIRED_SYNC, ev('turn:start', { role: 'drawer', word: 'cat', round: 1 }),
      act('beginStroke', { x: 10, y: 20, color: '#f00', size: 2 }),
      act('moveStroke', { x: 30, y: 40, color: '#f00', size: 2 }),
      act('endStroke'),
      act('moveStroke', { x: 50, y: 60, color: '#f00', size: 2 }),
    ],
    expected: { role: 'drawer', gate: 'none' },
    check: (h) => assert.deepEqual(h.emits, [
      { name: 'game:stroke', payload: { x: 10, y: 20, color: '#f00', size: 2, last: null } },
      {
        name: 'game:stroke',
        payload: { x: 30, y: 40, color: '#f00', size: 2, last: { x: 10, y: 20 } },
      },
    ], 'exactly two emits — endStroke emits nothing (R2, game.js:131-136) and the drawing flag gates the follow-up move'),
  },
  {
    name: 'endStroke — no-op when the pointer is not down (no emit, no state change)',
    steps: [
      PAIRED_SYNC, ev('turn:start', { role: 'drawer', word: 'cat', round: 1 }),
      act('endStroke'),
    ],
    expected: { role: 'drawer', showGiveup: true, gate: 'none' },
    check: (h) => assert.equal(h.emits.length, 0),
  },

  // -- R1 structural proof: pure-inbound replay emits ZERO ------------------
  {
    name: 'R1 structural — a full pure-inbound flow (incl. an unknown event) emits nothing',
    steps: [
      PAIRED_SYNC,
      ev('turn:start', { role: 'drawer', word: 'cat', round: 1 }),
      ev('game:stroke', { x: 1, y: 2, last: null, color: '#000', size: 1 }),
      ev('game:guess', { username: 'bob', text: 'cat', correct: false }),
      ev('room:paused', { username: 'bob' }),
      ev('game:resumed', { waiting: false, round: 1, segments: SEGMENTS, endsAt: 70000 }),
      ev('turn:end', {
        guesserCorrect: false, reason: 'timeout', word: 'cat',
        score: [{ username: 'alice', points: 0 }, { username: 'bob', points: 0 }],
      }),
      ev('round:end', { reason: 'correct', word: 'cat', guesserUsername: 'alice' }),
      ev('timer:error', { message: 'owned by App, never the core' }),
      ev('game:end', { turnsPlayed: 1 }),
    ],
    expected: { status: 'game-over', role: null, gate: 'none', async: null },
    check: (h) => {
      assert.equal(h.emits.length, 0, 'reduce.js never emits — inbound side effects are ports only (R1)');
      assert.ok(h.feeds.length > 0, 'inbound events DID act — via feed/render ports');
    },
  },
];

// ---------------------------------------------------------------------------
// Runner — plain node:assert, no framework (A6).
// ---------------------------------------------------------------------------

let passed = 0;
const failed = [];
for (const row of TABLE) {
  try {
    runRow(row);
    passed += 1;
    console.log(`PASS  ${row.name}`);
  } catch (err) {
    failed.push(row.name);
    console.log(`FAIL  ${row.name}\n      ${err.message.split('\n').join('\n      ')}`);
  }
}

console.log(`\n${passed}/${TABLE.length} rows passed`);
if (failed.length > 0) {
  console.log('FAILED rows:');
  for (const name of failed) console.log(`  - ${name}`);
  process.exit(1);
}
console.log('core-tests: OK (doc 04 §5.4 matrix complete)');