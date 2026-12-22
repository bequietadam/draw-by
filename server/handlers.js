// server/handlers.js — socket.io event wiring.
//
// Step 7a (this file): timer preference layer only.
//   - Per-connection in-memory Map: socket.id -> seconds|null (RULES.UNLIMITED).
//     Stored only; NEVER applied to a running game. The server reads it when a
//     player's NEXT game starts (wired in step 7b).
//   - `timer:set {seconds}` handler with a punitive, server-enforced rate
//     limiter (values from RULES.TIMER_RATE_LIMIT):
//       * rolling WINDOW_MS (30s) window of change attempts per connection;
//       * the 11th change inside the window -> BAN_MS (60s) ban;
//       * the next violation (an attempt during OR after that ban) ->
//         ESCALATED_BAN_MS (1800s) ban;
//       * further violations HOLD at the 30-minute ban (no extension, no
//         demotion back to 60s).
//     Banned connections receive `timer:error {remainingSeconds}` on every
//     blocked attempt.
//
// Invalid-seconds policy (documented choice): seconds must be one of
// RULES.TIMER_OPTIONS or null (unlimited); anything else is SILENTLY IGNORED —
// not stored, not answered (the locked `timer:error` contract is reserved for
// rate-limit bans) and it does NOT count toward the rate-limit window.
//
// Step 7b will extend register(io) with profile/match/room/game handlers
// inside the same connection callback; the rate limiter and preference store
// are small exported factories so tests (and 7b) can drive them directly.

import { RULES } from './rules.js'

const { WINDOW_MS, MAX_CHANGES, BAN_MS, ESCALATED_BAN_MS } = RULES.TIMER_RATE_LIMIT

/** Valid `timer:set` values: TIMER_OPTIONS (30|60|90|210) or null (unlimited). */
export function isValidTimerSeconds(seconds) {
  return seconds === RULES.UNLIMITED || RULES.TIMER_OPTIONS.includes(seconds)
}

/**
 * Per-connection punitive rate limiter for `timer:set` attempts.
 * Pure factory with an injectable clock (default Date.now) for tests.
 *
 * check() -> {ok: true} on an allowed change, or
 *            {ok: false, remainingSeconds} on a blocked/violating attempt.
 *
 * Ladder: violation #1 -> 60s ban; violation #2 (attempt during or after the
 * first ban, or re-breaking the window) -> 1800s ban; violations >=3 hold at
 * the current ban (attempts inside an active ban never extend it).
 */
export function createRateLimiter(now = () => Date.now()) {
  const state = { attempts: [], banUntil: 0, violations: 0 }
  return {
    state,
    check() {
      const t = now()
      const inBan = t < state.banUntil
      if (!inBan) {
        // Rolling window: drop attempts older than WINDOW_MS, record this one.
        state.attempts = state.attempts.filter((ts) => t - ts < WINDOW_MS)
        state.attempts.push(t)
      }
      const overLimit = !inBan && state.attempts.length > MAX_CHANGES
      if (!inBan && !overLimit) return { ok: true }

      // Violation: attempt made during an active ban, or the attempt that
      // broke the rolling-window limit.
      state.violations += 1
      if (state.violations === 1) state.banUntil = t + BAN_MS
      else if (state.violations === 2) state.banUntil = t + ESCALATED_BAN_MS
      else if (!inBan) state.banUntil = t + ESCALATED_BAN_MS // hold at 1800s
      // else: inside the escalated ban — hold (keep the current ban as-is).
      return { ok: false, remainingSeconds: Math.ceil((state.banUntil - t) / 1000) }
    },
  }
}

/**
 * Timer preference store: socket.id -> seconds|null. Stored only; read when a
 * player's NEXT game is created (step 7b). Never mutated for a running game.
 */
export function createTimerPreferenceStore() {
  const prefs = new Map()
  return {
    prefs,
    set(socketId, seconds) {
      prefs.set(socketId, seconds)
    },
    get(socketId) {
      return prefs.get(socketId) ?? null
    },
    remove(socketId) {
      prefs.delete(socketId)
    },
  }
}

/**
 * Register all socket handlers on `io`.
 * Optional {now} injects a clock into the rate limiters (tests only).
 * Returns {prefs, limiters} for step 7b / test access.
 */
export function register(io, { now } = {}) {
  const prefs = createTimerPreferenceStore()
  const limiters = new Map() // socket.id -> createRateLimiter()

  const limiterFor = (socketId) => {
    let limiter = limiters.get(socketId)
    if (!limiter) {
      limiter = createRateLimiter(now)
      limiters.set(socketId, limiter)
    }
    return limiter
  }

  io.on('connection', (socket) => {
    // ---- Step 7a: timer preference layer (step 7b adds more handlers here) ----
    socket.on('timer:set', (payload = {}) => {
      const seconds = payload?.seconds
      // Invalid seconds: silently ignored (policy documented in the header).
      if (!isValidTimerSeconds(seconds)) return
      const verdict = limiterFor(socket.id).check()
      if (!verdict.ok) {
        socket.emit('timer:error', { remainingSeconds: verdict.remainingSeconds })
        return
      }
      // Valid change: stored only — never applied to a running game.
      prefs.set(socket.id, seconds)
    })

    socket.on('disconnect', () => {
      prefs.remove(socket.id)
      limiters.delete(socket.id)
    })
  })

  return { prefs, limiters }
}