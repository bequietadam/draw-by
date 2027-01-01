// server/rules.js — pure, transport-independent rules engine (PLAN Step 4).
//
// Conventions (mirrored in CONTEXT.md):
// - Purity/Immutability: every exported function is side-effect-free and returns a
//   NEW state object (shallow copy with updated fields); the input state is never
//   mutated. A no-op call (wrong guess, expired-game tick, ...) returns a
//   structurally identical copy. `state.words` is treated as read-only and shared
//   by reference.
// - Determinism: RNG is mulberry32 carried as a plain integer in `state.rngState`,
//   so a seeded game replays identically; without a seed each game gets a random
//   seed (and thus a random first drawer).
// - No socket.io, no timers, no I/O: the caller drives `tick(state, now)` and
//   guesses with its own clock/transport. Optional `now` parameters default to
//   Date.now() and exist for deterministic tests.
// - Scoring: time-based — a correct guess in a timed game awards
//   `max(0, ceil((deadline − now) / 1000))` points (the remaining clock
//   seconds); unlimited mode (deadline === null) awards 0 points.
// - `lastResult` records the most recent completed turn:
//   `{guesserCorrect, points, word, round}` — the word is what Step 6 reveals
//   on giveup; `points` is what the guesser earned this turn (0 when incorrect).
//
// State shape (owned here, simple + deterministic):
//   {phase: 'playing'|'ended', timerSeconds, totalTurns, round, drawer, guesser,
//    word, wordLength, deadline (epoch ms|null), score: [p0, p1], rngState,
//    words, lastResult}

import { WORDS } from './words.js';

export const RULES = {
  TIMER_OPTIONS: [30, 60, 90, 210],
  DEFAULT_TIMER_SECONDS: 60,
  UNLIMITED: null,
  TURNS: 10,
  TIMER_RATE_LIMIT: { WINDOW_MS: 30000, MAX_CHANGES: 10, BAN_MS: 60000, ESCALATED_BAN_MS: 1800000 }
};

// mulberry32 single step: returns [float in [0,1), next integer seed]
function nextRand(a) {
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return [((t ^ (t >>> 14)) >>> 0) / 4294967296, a];
}

function wordFrom(list, value) {
  return list[Math.floor(value * list.length) % list.length];
}

// Pure: returns the word that `advance` would pick for the next turn from the
// state's rngState + words source (does not consume the RNG state).
export function pickWord(state) {
  const list = state.words ?? WORDS;
  const [value] = nextRand(state.rngState);
  return wordFrom(list, value);
}

// timerSeconds must be one of RULES.TIMER_OPTIONS or null (unlimited);
// invalid/missing values fall back to RULES.DEFAULT_TIMER_SECONDS.
// `words` overrides the ./words.js source (testing); `seed` makes the game
// deterministic (word order + first drawer); `now` fixes the initial deadline.
export function createGame({ words, seed, timerSeconds, now = Date.now() } = {}) {
  const list = Array.isArray(words) && words.length > 0 ? words : WORDS;
  const ts = timerSeconds === RULES.UNLIMITED || RULES.TIMER_OPTIONS.includes(timerSeconds)
    ? timerSeconds
    : RULES.DEFAULT_TIMER_SECONDS;
  const rng0 = seed === undefined || seed === null
    ? (Math.random() * 4294967296) >>> 0
    : seed >>> 0;
  const [drawerPick, rng1] = nextRand(rng0);
  const drawer = drawerPick < 0.5 ? 0 : 1;
  const [wordPick, rng2] = nextRand(rng1);
  const word = wordFrom(list, wordPick);
  return {
    phase: 'playing',
    timerSeconds: ts,
    totalTurns: RULES.TURNS,
    round: 1,
    drawer,
    guesser: 1 - drawer,
    word,
    wordLength: word.length,
    deadline: ts === RULES.UNLIMITED ? null : now + ts * 1000,
    score: [0, 0],
    rngState: rng2,
    words: list,
    lastResult: null
  };
}

// Internal: record a completed turn, then advance (or end the game on the last
// turn). Never called with a non-playing state from the public entry points.
function endTurn(state, guesserCorrect, now) {
  if (state.phase !== 'playing') return { ...state };
  const score = [...state.score];
  const points = guesserCorrect
    ? (state.deadline === null ? 0 : Math.max(0, Math.ceil((state.deadline - now) / 1000)))
    : 0;
  if (guesserCorrect) score[state.guesser] += points;
  const ended = {
    ...state,
    score,
    lastResult: { guesserCorrect, points, word: state.word, round: state.round }
  };
  if (ended.round >= ended.totalTurns) return { ...ended, phase: 'ended' };
  return advance(ended, now);
}

// Normalize per PLAN Assumptions (lowercase, trim, strip non-letters) before
// comparing. Correct guess -> turn ends (guesser scores) and roles swap.
export function applyGuess(state, text, now = Date.now()) {
  if (state.phase !== 'playing' || typeof text !== 'string') return { ...state };
  const normalized = text.toLowerCase().trim().replace(/[^a-z]/g, '');
  if (normalized !== state.word) return { ...state };
  return endTurn(state, true, now);
}

// Caller-driven clock. Unlimited mode (timerSeconds === null / deadline ===
// null) never expires a turn. Expiry ends the turn with guesserCorrect:false.
export function tick(state, now) {
  if (state.phase !== 'playing') return { ...state };
  if (state.timerSeconds === RULES.UNLIMITED || state.deadline === null) return { ...state };
  if (now >= state.deadline) return endTurn(state, false, now);
  return { ...state };
}

// Move to the next turn: round++, roles swap, fresh word, fresh deadline
// (null in unlimited mode). Ends the game once all turns are played.
export function advance(state, now = Date.now()) {
  if (state.phase !== 'playing') return { ...state };
  if (state.round >= state.totalTurns) return { ...state, phase: 'ended' };
  const list = state.words ?? WORDS;
  const [value, rngState] = nextRand(state.rngState);
  const word = wordFrom(list, value);
  return {
    ...state,
    round: state.round + 1,
    drawer: 1 - state.drawer,
    guesser: 1 - state.guesser,
    word,
    wordLength: word.length,
    deadline: state.timerSeconds === RULES.UNLIMITED ? null : now + state.timerSeconds * 1000,
    rngState
  };
}

// Ends the current turn with guesserCorrect:false (word revealed to both via
// lastResult.word). Mode-agnostic; handler-level rules (drawer-only, unlimited
// games only) are enforced later in Step 7b.
export function giveUp(state) {
  return endTurn(state, false, Date.now());
}