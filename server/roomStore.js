// server/roomStore.js
// RoomStore interface + in-memory implementation (doc 01 §3.1, §6.4).
//
// Records are JSON in/out. Callers pass JSON-serializable objects to set()
// and receive parsed objects back from get() (null when missing/expired).
// Internally every value is stored as a JSON string — the exact shape a
// future Redis adapter would persist — so this module is the swap point for
// a Redis-backed store without touching callers.
//
// Expiry is an idle TTL: set() and get() refresh expiresAt = now + ttlMs
// (last touch wins). A periodic sweeper drops expired records and calls the
// optional onSweep(now) hook; the timer is unref()'d so it never keeps the
// process alive.

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24h idle TTL
const DEFAULT_SWEEP_MS = 60 * 1000; // sweep every minute

/**
 * Create an in-memory RoomStore.
 * @param {object} [opts]
 * @param {number} [opts.ttlMs] idle TTL; refreshed by set()/get() (default 24h)
 * @param {number} [opts.sweepMs] sweeper interval (default 60s)
 * @param {(now: number) => void} [opts.onSweep] hook invoked each sweep with Date.now()
 */
export function createMemoryStore(opts = {}) {
  const ttlMs = Number.isFinite(opts.ttlMs) ? opts.ttlMs : DEFAULT_TTL_MS;
  const sweepMs = Number.isFinite(opts.sweepMs) ? opts.sweepMs : DEFAULT_SWEEP_MS;
  const onSweep = typeof opts.onSweep === 'function' ? opts.onSweep : null;

  // code -> { json: string, expiresAt: number }
  const records = new Map();

  const isExpired = (entry, now) => entry.expiresAt <= now;

  /** Store `record` (JSON-serialized internally) under `code`, refreshing its TTL. */
  function set(code, record) {
    if (typeof code !== 'string' || code.length === 0) {
      throw new TypeError('roomStore.set: code must be a non-empty string');
    }
    records.set(code, {
      json: JSON.stringify(record),
      expiresAt: Date.now() + ttlMs,
    });
  }

  /** Parsed record for `code`, or null if missing/expired. Refreshes the TTL. */
  function get(code) {
    const entry = records.get(code);
    if (!entry) return null;
    const now = Date.now();
    if (isExpired(entry, now)) {
      records.delete(code);
      return null;
    }
    entry.expiresAt = now + ttlMs; // idle TTL: last touch refreshes expiry
    return JSON.parse(entry.json);
  }

  /** Remove `code` immediately (no-op if absent). */
  function remove(code) {
    records.delete(code);
  }

  /** Live (non-expired) room codes. */
  function keys() {
    const now = Date.now();
    const live = [];
    for (const [code, entry] of records) {
      if (!isExpired(entry, now)) live.push(code);
    }
    return live;
  }

  // Periodic sweeper: drop expired records, then notify the optional hook.
  // unref()'d so an idle process can always exit — no timer leak.
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [code, entry] of records) {
      if (isExpired(entry, now)) records.delete(code);
    }
    if (onSweep) onSweep(now);
  }, sweepMs);
  timer.unref();

  return { set, get, delete: remove, keys };
}

let _store = null;

/**
 * Lazy singleton store (shared by handlers/index). First call may pass opts;
 * later calls ignore them and return the same instance.
 */
export function getStore(opts) {
  if (!_store) _store = createMemoryStore(opts);
  return _store;
}