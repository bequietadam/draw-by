// scripts/smoke-modes.js — PLAN-game-modes step 13: RUN 1 — mode-flow smoke.
//
// Covers the game-modes SERVER flows that no existing smoke exercises:
//   A. `room:create {mode:'async'}` → `room:created {code}` — a code-based
//      async room created BY CODE (A2: the creator's mode binds the room).
//   B. `room:join {code}` → `paired` carrying the SAME code (X5 — every game
//      is URL-shareable); the joiner silently inherits the room's mode.
//   C. async-from-match-time proof (X8): the drawer bot (role read from
//      turn:start — SMOKE SEAT RULE: the first drawer is RANDOM per game and
//      alternates each round, so NEVER hardcode a seat) strokes via
//      game:draw (recorded under <code>:rec, NO live game:stroke echo — the
//      async-only gate), then game:submit seals the round → the guesser bot
//      receives the targeted `room:updated {phase:'guessing', segments[]}`
//      seal. No conversion is involved (A6: the old 9b branch is gone).
//   D. code-based rejoin (A5): the drawer bot closes; reconnects with the
//      SAME deviceId + player:identify → `room:snapshot {mode:'async',
//      role:'drawer', code}` (fetch-on-connect, async gate); then
//      `room:join {code}` → the deviceId-first scan short-circuits → NO
//      second `paired` (and no room:error) within the observation window.
//   E. join failures: unknown well-formed code → `room:error {reason:
//      'not-found'}`; a third bot joining the FULL room → `room:error
//      {reason:'full'}`.
//
// Conventions copied from smoke-sync.js / smoke-async.js: fresh child per run
// (spawned here, port-probed, SIGTERM + SIGKILL guards, overall deadline),
// socket.io-client bots with onAny log + consuming waitFor, profile:set
// before pairing, ROUND_ADVANCE_MS env knob, role-adaptive seats.
//
// Prints MODES-OK only when ALL assertions pass; exit 0 on success, non-zero +
// reason on failure. RUN 2 (sync pause/resume + destroy + full regression) is
// added by PLAN-game-modes step 14.
//
// Usage: node scripts/smoke-modes.js

import { spawn } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HOST = '127.0.0.1'
const PORT = 3000 // server/index.js hardcodes this (locked, Cross-step notes)
const TIMER_SECONDS = 30 // timer:set value -> timed game
const ROUND_ADVANCE_MS = '200' // handlers.js startGame env knob — fast round-end advance
const COUNTRY_CODE = 'AD' // valid entry of shared/countries.js COUNTRIES (profile:set)
const OVERALL_DEADLINE_MS = 60_000 // hard guard: never hang
const STEP_TIMEOUT_MS = 15_000 // per-event wait
const SPAWN_WAIT_MS = 15_000 // server listen wait
const STROKE_SPACING_MS = 70 // rate-limiter-friendly stroke spacing (smoke-async)
const REJOIN_WAIT_MS = 1_200 // "no second paired" observation window (D)

// pairing.js locked room-code alphabet + the handler's ROOM_CODE_RE mirror —
// used to build a WELL-FORMED but unknown code for the 'not-found' probe.
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const ROOM_CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/

const results = [] // {ok, label}
const bots = []
let child = null
let childOut = ''
let overallTimer = null

function check(label, cond, detail) {
  const ok = !!cond
  results.push({ ok, label })
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${label}${ok || !detail ? '' : ` — ${detail}`}`)
  return ok
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

class SmokeError extends Error {}

function killChild() {
  if (!child) return
  try {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  } catch {
    /* already dead */
  }
}

function killChildHard() {
  if (!child) return
  try {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  } catch {
    /* already dead */
  }
}

function failNow(reason) {
  console.error(`\nFAIL: ${reason}`)
  if (childOut) {
    console.error('--- server output (tail) ---')
    console.error(childOut.slice(-2000))
  }
  killChild()
  killChildHard()
  process.exit(1)
}

// Close the run's sockets, SIGTERM the child, wait for the port to free
// (SIGKILL fallback), so the process can exit without an orphan server.
async function finish() {
  for (const bot of bots) {
    try {
      bot.socket.close()
    } catch {
      /* ignore */
    }
  }
  killChild()
  let t0 = Date.now()
  while (await portInUse(PORT)) {
    if (Date.now() - t0 > 3000) {
      killChildHard()
      await sleep(300)
      break
    }
    await sleep(100)
  }
  const t1 = Date.now()
  while (await portInUse(PORT)) {
    if (Date.now() - t1 > 2000) break
    await sleep(100)
  }
  await sleep(150) // let SIGTERM land before we exit
}

async function portInUse(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: HOST, port })
    const done = (v) => {
      s.destroy()
      resolve(v)
    }
    s.once('connect', () => done(true))
    s.once('error', () => done(false))
    s.setTimeout(800, () => {
      s.destroy()
      resolve(false)
    })
  })
}

// Wait for the first UNCONSUMED log entry matching `events` (string or array)
// and optional predicate; matched entries are consumed so each wire event is
// handled exactly once. Returns {event, payload}. (smoke-sync.js pattern.)
function waitFor(bot, events, pred, timeoutMs, label) {
  const wanted = Array.isArray(events) ? events : [events]
  return new Promise((resolve, reject) => {
    let done = false
    const tryResolve = () => {
      if (done) return
      const hit = bot.log.find(
        (e) => !e.consumed && wanted.includes(e.event) && (!pred || pred(e.payload, e.event))
      )
      if (hit) {
        done = true
        hit.consumed = true
        clearTimeout(timer)
        bot.socket.offAny(onAny)
        resolve(hit)
      }
    }
    const onAny = () => tryResolve()
    const timer = setTimeout(() => {
      if (done) return
      done = true
      bot.socket.offAny(onAny)
      const seen =
        bot.log
          .slice(-6)
          .map((e) => e.event)
          .join(',') || 'none'
      reject(
        new SmokeError(
          `timeout waiting for ${wanted.join('|')} (${label}) on bot ${bot.name} after ${timeoutMs}ms; recent events: ${seen}`
        )
      )
    }, timeoutMs)
    bot.socket.onAny(onAny)
    tryResolve()
  })
}

async function connectBot(io, name, username, deviceId) {
  const socket = io(`http://${HOST}:${PORT}`, {
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  })
  const bot = { name, username, deviceId: deviceId ?? `smoke-device-${name}`, socket, log: [] }
  bots.push(bot)
  // socket.io-client v4 captures ALL incoming events via onAny() (see the
  // smoke-sync.js NOTE — socket.on('any', ...) subscribes to a literal
  // 'any' event the server never emits).
  socket.onAny((event, ...args) => {
    bot.log.push({ event, payload: args[0], consumed: false })
  })
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new SmokeError(`bot ${name}: connect timeout`)), STEP_TIMEOUT_MS)
    socket.once('connect', () => {
      clearTimeout(t)
      resolve()
    })
    socket.once('connect_error', (err) => {
      clearTimeout(t)
      reject(new SmokeError(`bot ${name}: connect_error ${err?.message ?? err}`))
    })
  })
  return bot
}

// Identify + timer preference + profile for one bot (profile:set is REQUIRED
// before any pairing/room action — the handlers gate on a stored profile).
async function identifyAndProfile(bot) {
  bot.socket.emit('player:identify', { deviceId: bot.deviceId })
  bot.socket.emit('timer:set', { seconds: TIMER_SECONDS })
  bot.socket.emit('profile:set', { username: bot.username, countryCode: COUNTRY_CODE })
  await sleep(200)
  const err = bot.log.find((e) => e.event === 'profile:error' || e.event === 'timer:error')
  if (err) failNow(`bot ${bot.name}: ${err.event} ${JSON.stringify(err.payload)} (bad profile?)`)
}

// A handful of light taps (~70ms spacing; rate-limiter friendly). Explicit-async:
// EVERY tap is recorded under <code>:rec by the async game:draw gate — async
// games have NO live game:stroke relay to the guesser. (smoke-async.js pattern.)
async function drawStrokes(bot, count) {
  let last = null
  for (let i = 0; i < count; i += 1) {
    const x = Number((0.2 + 0.6 * ((i % 7) / 6)).toFixed(3))
    const y = Number((0.5 + 0.3 * Math.sin(i * 0.9)).toFixed(3))
    bot.socket.emit('game:draw', { x, y, last, color: '#123456', size: 3 })
    last = { x, y }
    await sleep(STROKE_SPACING_MS)
  }
}

async function main() {
  overallTimer = setTimeout(
    () => failNow(`overall deadline (${OVERALL_DEADLINE_MS}ms) exceeded`),
    OVERALL_DEADLINE_MS
  )

  // 0. refuse to run if something already holds the port (orphan guard)
  if (await portInUse(PORT)) failNow(`port ${PORT} already in use — refusing to run`)

  // 1. spawn the server as our own child (killed on ALL exit paths)
  child = spawn(process.execPath, [path.join('server', 'index.js')], {
    cwd: ROOT,
    env: { ...process.env, ROUND_ADVANCE_MS },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (d) => {
    childOut += d
  })
  child.stderr.on('data', (d) => {
    childOut += d
  })
  let childDied = null
  child.on('exit', (code, signal) => {
    childDied = { code, signal }
  })

  // 2. wait for it to listen (TCP probe; index.js hardcodes port 3000)
  const t0 = Date.now()
  while (!(await portInUse(PORT))) {
    if (childDied) {
      failNow(`server exited early (code=${childDied.code}, signal=${childDied.signal})`)
    }
    if (Date.now() - t0 > SPAWN_WAIT_MS) {
      failNow(`server did not listen on port ${PORT} within ${SPAWN_WAIT_MS}ms`)
    }
    await sleep(150)
  }
  console.log(`server listening on ${HOST}:${PORT} (child pid ${child.pid})`)

  // 3. socket.io-client (dynamic import with default fallback)
  const mod = await import('socket.io-client')
  const io = mod.io ?? mod.default?.io
  if (typeof io !== 'function') throw new SmokeError('socket.io-client: no io export found')

  const A = await connectBot(io, 'A', 'SmokeA')
  const B = await connectBot(io, 'B', 'SmokeB')
  await identifyAndProfile(A)
  await identifyAndProfile(B)

  // ---- A. room:create {mode:'async'} → room:created {code} ----
  A.socket.emit('room:create', { mode: 'async' })
  const created = (await waitFor(A, 'room:created', null, STEP_TIMEOUT_MS, 'room:created')).payload
  check(
    'A: room:create {mode:"async"} → room:created with a 5-char room code',
    typeof created?.code === 'string' && ROOM_CODE_RE.test(created.code),
    JSON.stringify(created)
  )
  const roomCode = created?.code
  if (typeof roomCode !== 'string') failNow('no room code — cannot continue')

  // ---- B. room:join {code} → paired WITH the matching code (X5) ----
  B.socket.emit('room:join', { code: roomCode })
  const pairedA = (await waitFor(A, 'paired', null, STEP_TIMEOUT_MS, 'paired A')).payload
  const pairedB = (await waitFor(B, 'paired', null, STEP_TIMEOUT_MS, 'paired B')).payload
  check(
    'B: room:join {code} → paired on BOTH sides WITH the matching code (X5)',
    pairedA?.code === roomCode &&
      pairedB?.code === roomCode &&
      pairedA?.you?.id === A.socket.id &&
      pairedA?.you?.username === 'SmokeA' &&
      pairedA?.opponent?.username === 'SmokeB' &&
      pairedB?.you?.id === B.socket.id &&
      pairedB?.you?.username === 'SmokeB' &&
      pairedB?.opponent?.username === 'SmokeA',
    JSON.stringify({ pairedA, pairedB })?.slice(0, 220)
  )

  // ---- SMOKE SEAT RULE: read roles from turn:start — NEVER hardcode ----
  // The first drawer is RANDOM per game (rules.js createGame) and alternates
  // each round, so the seats are determined from the payloads and the flow
  // adapts (smoke-sync.js / smoke-async.js pattern).
  const tsA = (await waitFor(A, 'turn:start', null, STEP_TIMEOUT_MS, 'turn:start A')).payload
  const tsB = (await waitFor(B, 'turn:start', null, STEP_TIMEOUT_MS, 'turn:start B')).payload
  const drawerIsA = tsA?.role === 'drawer'
  const drawerBot = drawerIsA ? A : B
  const guesserBot = drawerIsA ? B : A
  const dTs = drawerIsA ? tsA : tsB
  const gTs = drawerIsA ? tsB : tsA
  const word = dTs?.word
  check(
    `C: the ${drawerIsA ? 'A' : 'B'} seat is the drawer WITH the word (role read from turn:start)`,
    dTs?.role === 'drawer' && typeof word === 'string' && word.length > 0,
    JSON.stringify(dTs)?.slice(0, 140)
  )
  check(
    `C: the ${drawerIsA ? 'B' : 'A'} seat is the guesser WITHOUT the word`,
    gTs?.role === 'guesser' && !('word' in gTs) && !JSON.stringify(gTs).includes(String(word)),
    JSON.stringify(gTs)?.slice(0, 140)
  )
  console.log(
    `[SEATS] round-1 drawer = bot ${drawerIsA ? 'A' : 'B'}, ` +
      `guesser = bot ${drawerIsA ? 'B' : 'A'} (random first drawer — flow adapts)`
  )

  // ---- C. async-from-match-time proof (X8) + async-only gate ----
  // Strokes are recorded under <code>:rec — NO live game:stroke echo reaches
  // the guesser (async games have no live relay; the old 9b conversion is
  // gone, so nothing can turn this into a sync-style stream either).
  await drawStrokes(drawerBot, 5)
  check(
    'C: async-only gate — drawer strokes produce NO live game:stroke echo on the guesser',
    !guesserBot.log.some((e) => e.event === 'game:stroke'),
    `${guesserBot.log.filter((e) => e.event === 'game:stroke').length} echo(es)`
  )
  // Seal: the drawer submits → the guesser receives the targeted word-free
  // room:updated {phase:'guessing', ...guesserView, segments[]}.
  drawerBot.socket.emit('game:submit')
  const seal = (
    await waitFor(
      guesserBot,
      'room:updated',
      (p) => p?.phase === 'guessing',
      STEP_TIMEOUT_MS,
      'room:updated seal'
    )
  ).payload
  check(
    'C: async-from-match-time proof — drawer game:submit seals → guesser receives room:updated {phase:"guessing", segments[]}',
    seal?.phase === 'guessing' && Array.isArray(seal?.segments),
    JSON.stringify(seal)?.slice(0, 220)
  )

  // ---- D. code-based rejoin: SAME deviceId + identify → snapshot, then
  //         room:join short-circuits (NO second paired) ----
  drawerBot.socket.close()
  await sleep(250) // let the async disconnect branch land (entry/record stay)
  const A2 = await connectBot(io, 'A2', 'SmokeA', A.deviceId)
  A2.socket.emit('player:identify', { deviceId: A.deviceId })
  const snap = (
    await waitFor(A2, 'room:snapshot', (p) => p?.mode === 'async', STEP_TIMEOUT_MS, 'room:snapshot')
  ).payload
  check(
    'D: rejoin — drawer reconnects with the SAME deviceId + identify → room:snapshot {mode:"async", role:"drawer", code}',
    snap?.mode === 'async' && snap?.role === 'drawer' && snap?.code === roomCode,
    JSON.stringify(snap)?.slice(0, 220)
  )
  // Refresh the profile/timer prefs (the snapshot above needed no profile —
  // identify restored it via deviceProfiles, X7 — but room:join gates on one).
  A2.socket.emit('profile:set', { username: 'SmokeA', countryCode: COUNTRY_CODE })
  A2.socket.emit('timer:set', { seconds: TIMER_SECONDS })
  A2.socket.emit('room:join', { code: roomCode })
  await sleep(REJOIN_WAIT_MS)
  const pairedSeen = A2.log.filter((e) => e.event === 'paired')
  const errSeen = A2.log.filter((e) => e.event === 'room:error')
  check(
    `D: rejoin — room:join {code} → NO second paired (and no room:error) within the ${REJOIN_WAIT_MS}ms window`,
    pairedSeen.length === 0 && errSeen.length === 0,
    `paired=${pairedSeen.length}, room:error=${JSON.stringify(errSeen.map((e) => e.payload))}`
  )

  // ---- E. join failures ----
  // E1: well-formed but unknown code → 'not-found'. The probe code differs
  // from the live room code in its first character (guaranteed distinct,
  // still matches ROOM_CODE_RE so pairing is actually consulted).
  const C = await connectBot(io, 'C', 'SmokeC')
  C.socket.emit('profile:set', { username: 'SmokeC', countryCode: COUNTRY_CODE })
  await sleep(150)
  const firstChar = CODE_ALPHABET.split('').find((ch) => ch !== roomCode[0])
  const unknownCode = firstChar + roomCode.slice(1)
  C.socket.emit('room:join', { code: unknownCode })
  const e1 = (
    await waitFor(C, 'room:error', (p) => p?.reason === 'not-found', STEP_TIMEOUT_MS, 'room:error not-found')
  ).payload
  check(
    'E: room:join unknown well-formed code → room:error {reason:"not-found"}',
    e1?.reason === 'not-found',
    JSON.stringify(e1)
  )

  // E2: a third bot joining the FULL room → 'full' (the pairing room's guest
  // slot is taken; the handler's games-map scan confirms the code is live).
  const D = await connectBot(io, 'D', 'SmokeD')
  D.socket.emit('profile:set', { username: 'SmokeD', countryCode: COUNTRY_CODE })
  await sleep(150)
  D.socket.emit('room:join', { code: roomCode })
  const e2 = (
    await waitFor(D, 'room:error', (p) => p?.reason === 'full', STEP_TIMEOUT_MS, 'room:error full')
  ).payload
  check(
    'E: a third bot joining the FULL room → room:error {reason:"full"}',
    e2?.reason === 'full',
    JSON.stringify(e2)
  )

  // ---- hygiene ----
  await sleep(300) // grace: let any stray event land
  check(
    'hygiene: no profile:error / timer:error across the main-flow bots (A/B/A2)',
    ![...A.log, ...B.log, ...A2.log].some((e) => e.event === 'profile:error' || e.event === 'timer:error')
  )
  check(
    'hygiene: no stray room:error on the main-flow bots (A/B/A2) — only C/D may see one',
    ![...A.log, ...B.log, ...A2.log].some((e) => e.event === 'room:error')
  )

  clearTimeout(overallTimer)
  const failed = results.filter((r) => !r.ok)
  if (failed.length) {
    console.error(`\n${failed.length} assertion(s) FAILED`)
    for (const f of failed) console.error(`  - ${f.label}`)
    await finish()
    process.exit(1)
  }
  console.log('\nMODES-OK')
  await finish()
  process.exit(0)
}

// Last-resort orphan guard: SIGKILL the server child no matter how we exit.
process.on('exit', () => {
  try {
    child?.kill('SIGKILL')
  } catch {
    /* ignore */
  }
})
process.on('uncaughtException', (err) => failNow(`uncaught exception: ${err?.stack ?? err}`))
process.on('unhandledRejection', (err) => failNow(`unhandled rejection: ${err?.stack ?? err}`))

main().catch((err) => failNow(`smoke error: ${err?.stack ?? err}`))