// server/pairing.js — in-memory pairing: FIFO quick-match queue + private rooms.
//
// No persistence anywhere (PLAN.md Assumptions / Cross-step notes): plain
// module state (arrays/Maps) keyed by socket.id. Callers handle disconnects
// by invoking leave(socketId).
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

/** @type {string[]} socket ids waiting for a quick match (FIFO) */
const queue = [];
/** @type {Map<string, {host: string|null, guest: string|null}>} live rooms by code */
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

/**
 * FIFO quick match — call when a player wants to be matched.
 * Returns the two paired socket ids [first, second] (FIFO order) once the
 * queue holds >= 2 players; otherwise null (still waiting, or the socket was
 * already queued / already in a room).
 */
export function quickMatch(socketId) {
  if (queue.includes(socketId) || playerRoom.has(socketId)) return null;
  queue.push(socketId);
  if (queue.length < 2) return null;
  const first = queue.shift();
  const second = queue.shift();
  return [first, second];
}

/**
 * Create a private room for a player. Returns the 5-char room code, or null
 * if the player is already in a room. A waiting (queued) player is removed
 * from the queue — hosting replaces waiting.
 */
export function createRoom(socketId) {
  if (playerRoom.has(socketId)) return null;
  const qi = queue.indexOf(socketId);
  if (qi !== -1) queue.splice(qi, 1);
  const code = generateCode();
  rooms.set(code, { host: socketId, guest: null });
  playerRoom.set(socketId, code);
  return code;
}

/**
 * Join a private room by code. Returns {host, guest} on success; null for a
 * malformed code (must match /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/), an
 * unknown code, a full room, or a player already in a room.
 */
export function joinRoom(socketId, code) {
  if (typeof code !== 'string' || !CODE_PATTERN.test(code)) return null;
  if (playerRoom.has(socketId)) return null;
  const room = rooms.get(code);
  if (!room || room.guest !== null) return null; // unknown or full
  const qi = queue.indexOf(socketId);
  if (qi !== -1) queue.splice(qi, 1); // joined instead of waiting
  room.guest = socketId;
  playerRoom.set(socketId, code);
  return { host: room.host, guest: socketId };
}

/**
 * Remove a player from the quick-match queue and/or their room. A room is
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
  const qi = queue.indexOf(socketId);
  if (qi !== -1) {
    queue.splice(qi, 1);
    removed = true;
  }
  return removed;
}