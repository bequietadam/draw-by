// server/pairing.js — in-memory pairing: per-mode FIFO quick-match queues + private rooms.
//
// No persistence anywhere (PLAN.md Assumptions / Cross-step notes): plain
// module state (arrays/Maps) keyed by socket.id. Callers handle disconnects
// by invoking leave(socketId).
//
// Modes (game-modes plan A1/A2): quick-match queues are FIFO PER MODE with
// no cross-mode fallback — a sync waiter and an async waiter never pair;
// each waits indefinitely for a same-mode partner. Omitted mode defaults to
// 'sync' (backward compatible); only exactly 'async' selects the async pool,
// any other value is normalized to 'sync' (fail-safe). Room records carry
// the creator's mode; joiners silently inherit it.
//
// Timer duration (async-play phase 2 step 3, doc 13 §1.3-1/§2.9/§3.1 S2):
// queues are additionally bucketed BY TIMER DURATION within each mode — a
// quick match only pairs players with equal timerSeconds. null/undefined
// (unlimited) forms ONE shared bucket, so both-null players match as "same
// (unlimited) duration" (Q-4.7). Omitted duration stays backward-compatible:
// legacy callers keep pairing with anyone (single unlimited bucket).
//
// Room lifecycle (step 5 decision): a room is NOT destroyed when the pair is
// complete — it stays alive until both players have left(). leave() removes
// the player from the queue and/or their room; a room with zero players left
// is deleted, so stale codes always fail afterwards. (Game end routes through
// the same cleanup path: both players leave.)

import { randomInt } from 'node:crypto';

// Locked alphabet (PLAN.md Cross-step notes): 5 chars, no O/0/I/1.
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const CODE_LENGTH = 5;
const CODE_PATTERN = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/;

/** Fail-safe mode normalization (A1): 'async' only if exactly 'async', else 'sync'. */
function normalizeMode(mode) {
  return mode === 'async' ? 'async' : 'sync';
}

/**
 * Queue-bucket key for a player's timer duration (step 3 / S2a, doc 13 §1.3-1).
 * Quick match only pairs players with equal timerSeconds, so the queue is
 * bucketed BY DURATION within each mode. null/undefined (unlimited / not
 * provided) collapse to one 'unlimited' bucket — Q-4.7 (user 2027-01-01):
 * both-null-duration players ARE matchable as "same (unlimited) duration".
 * Timed durations bucket by their numeric value, so 30 never pairs with 60.
 */
function durationKey(timerSeconds) {
  return timerSeconds === null || timerSeconds === undefined ? 'unlimited' : String(timerSeconds);
}

/** @type {Map<string, string[]>} socket ids waiting for a quick match, per mode+duration bucket (FIFO within each) */
const queues = new Map();
/** @type {Map<string, {host: string|null, guest: string|null, mode: string}>} live rooms by code */
const rooms = new Map();
/** @type {Map<string, string>} socket id -> room code the player belongs to */
const playerRoom = new Map();

function generateCode() {
  let code;
  do {
    code = '';
    for (let i = 0; i < CODE_LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  } while (rooms.has(code)); // retry on collision: codes unique among live rooms
  return code;
}

function queueFor(mode, timerSeconds) {
  const key = `${normalizeMode(mode)}|${durationKey(timerSeconds)}`;
  let q = queues.get(key);
  if (!q) {
    q = [];
    queues.set(key, q);
  }
  return q;
}

function queuedAnywhere(socketId) {
  for (const q of queues.values()) {
    if (q.includes(socketId)) return true;
  }
  return false;
}

function removeFromQueues(socketId) {
  for (const q of queues.values()) {
    const i = q.indexOf(socketId);
    if (i !== -1) {
      q.splice(i, 1);
      return true;
    }
  }
  return false;
}

/**
 * FIFO quick match within one mode AND timer duration — call when a player
 * wants to be matched. Only players with EQUAL timerSeconds pair (doc 13
 * §1.3-1 / §3.1 S2): the queue is bucketed by durationKey, so a 30s waiter
 * never pairs with a 60s or unlimited waiter. null/undefined (unlimited /
 * not provided) share one bucket — both-null players match per Q-4.7.
 * Returns the two paired socket ids [first, second] (FIFO order) once that
 * mode+duration bucket holds >= 2 players; otherwise null (still waiting, or
 * the socket was already queued / already in a room). Mode defaults to 'sync'
 * when omitted; only exactly 'async' selects the async pool — any other
 * value normalizes to 'sync' (fail-safe, A1). NO cross-mode fallback: a
 * sync waiter and an async waiter never pair; each waits indefinitely for
 * a same-mode, same-duration partner.
 */
export function quickMatch(socketId, mode, timerSeconds) {
  const m = normalizeMode(mode);
  if (queuedAnywhere(socketId) || playerRoom.has(socketId)) return null;
  const q = queueFor(m, timerSeconds);
  q.push(socketId);
  if (q.length < 2) return null;
  const first = q.shift();
  const second = q.shift();
  return [first, second];
}

/**
 * Create a private room for a player. Returns the 5-char room code, or null
 * if the player is already in a room. The room record carries the creator's
 * (normalized) mode; joiners silently inherit it (A2). A waiting (queued)
 * player is removed from the queue — hosting replaces waiting.
 */
export function createRoom(socketId, mode) {
  if (playerRoom.has(socketId)) return null;
  removeFromQueues(socketId);
  const code = generateCode();
  rooms.set(code, { host: socketId, guest: null, mode: normalizeMode(mode) });
  playerRoom.set(socketId, code);
  return code;
}

/**
 * Join a private room by code. Returns {host, guest, mode} on success — the
 * joiner silently inherits the room's (creator's) mode; their own preference
 * is ignored for joining (A2). null for a malformed code (must match
 * /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/), an unknown code, a full room,
 * or a player already in a room.
 */
export function joinRoom(socketId, code) {
  if (typeof code !== 'string' || !CODE_PATTERN.test(code)) return null;
  if (playerRoom.has(socketId)) return null;
  const room = rooms.get(code);
  if (!room || room.guest !== null) return null; // unknown or full
  removeFromQueues(socketId); // joined instead of waiting
  room.guest = socketId;
  playerRoom.set(socketId, code);
  return { host: room.host, guest: socketId, mode: room.mode };
}

/**
 * Remove a player from the quick-match queue(s) and/or their room. A room is
 * destroyed once its last player leaves. Returns true if anything was
 * removed, false otherwise (e.g. unknown socket id).
 */
export function leave(socketId) {
  let removed = false;
  const code = playerRoom.get(socketId);
  if (code !== undefined) {
    playerRoom.delete(socketId);
    const room = rooms.get(code);
    if (room) {
      if (room.host === socketId) room.host = null;
      if (room.guest === socketId) room.guest = null;
      if (room.host === null && room.guest === null) rooms.delete(code); // empty -> destroy
    }
    removed = true;
  }
  if (removeFromQueues(socketId)) removed = true;
  return removed;
}