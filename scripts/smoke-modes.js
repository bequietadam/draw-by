// scripts/smoke-modes.js — PLAN-game-modes steps 13+14: RUN 1 (mode flows) +
// RUN 2 (sync pause/resume + destroy triggers) + shared helpers.
//
// RUN 1 — the game-modes SERVER flows that no existing smoke exercises:
//   A. `room:create {mode:'async'}` → `room:created {code}` — a code-based
//      async room created BY CODE (A2: the creator's mode binds the room).
//   B. `room:join {code}` → `paired` carrying the SAME code (X5 — every game
//      is URL-shareable); the joiner silently inherits the room's mode.
//   C. async-from-match-time proof (X8): the drawer bot (role read from
//      turn:start — SMOKE SEAT RULE: the first drawer is RANDOM per game and
//      alternates each round, so NEVER hardcode a seat) strokes via
//      game:stroke (recorded under <code>:rec, NO live game:stroke echo — the
//      async-only gate), then game:submit seals the round → the guesser bot
//      receives the targeted `room:updated {phase:'guessing', segments[]}`
//      seal. No conversion is involved (A6: the old 9b branch is gone).
//   D. code-based rejoin (A5): the DRAWER bot closes; reconnects with the
//      DRAWER's SAME deviceId + player:identify → `room:snapshot
//      {mode:'async', role:'drawer', code}` (fetch-on-connect, async gate);
//      then `room:join {code}` → the deviceId-first scan short-circuits → NO
//      second `paired` (and no room:error) within the observation window.
//      (SMOKE SEAT RULE: the rejoin carries the DRAWER's identity — the
//      first drawer is RANDOM per game, so hardcoding either bot's deviceId
//      breaks half the runs.)
//   E. join failures: unknown well-formed code → `room:error {reason:
//      'not-found'}`; a third bot joining the FULL room → `room:error
//      {reason:'full'}`. E2 ('full') runs BEFORE D: the disconnecting
//      drawer leaves the pairing room (pairing.js leave() frees their
//      slot), so the room is only FULL while the intact pair still holds
//      both slots — seat-independent probe order.
//
// RUN 2 (step 14) — the SYNC pause/resume flow + the pause-lifetime destroy
// triggers (A3), fresh child, role-adaptive:
//   1. A+B pair SYNC (`room:create {mode:'sync'}` + `room:join`) → `paired`
//      WITH the code (X5); roles read from turn:start; the word is kept in
//      script memory (out-of-band).
//   2. sync proof: the drawer bot draws → the guesser bot receives LIVE
//      `game:stroke` echoes (the sync relay — the async gate is shut here).
//   3. the guesser bot closes → the remaining player receives
//      `room:paused {code, username}` (username = the DISCONNECTING player).
//   4. X4 fence: further strokes while paused produce NO echo (the handler
//      returns before the broadcast).
//   5. the guesser bot reconnects (SAME deviceId) + identify → BOTH bots
//      receive `game:resumed` (identity resume; the drawer copy carries the
//      word, both copies carry the cumulative `:rec` segments).
//   6. play resumes — new strokes echo; the guesser guesses CORRECTLY (word
//      from script memory) → `game:guess correct:true` + `turn:end
//      {reason:'correct', guesserCorrect:true}` (totalTurns=6 → not final).
//   7. destroy trigger (a): the guesser closes again → `room:paused`, then
//      the remaining player's `game:leave` (Home — UNFENCED while paused)
//      destroys the game → a fresh bot `room:join {code}` → `room:error
//      'not-found'`.
//   8. both-gone variant: a SECOND sync pair (the remaining player re-hosts)
//      → pause → reconnect (resume) → pause again → BOTH sockets close
//      (the destroy branch — silent, no emit) → a fresh bot `room:join
//      {code}` → `room:error 'not-found'`.
//
// Conventions copied from smoke-sync.js / smoke-async.js: fresh child per run
// (spawned here, port-probed, SIGTERM + SIGKILL guards, overall deadline),
// socket.io-client bots with onAny log + consuming waitFor, profile:set
// before pairing, ROUND_ADVANCE_MS env knob, role-adaptive seats.
//
// DUMP_FIXTURES=1 additionally writes ONE fixture PER RUN to
// scripts/fixtures/ (doc 04 §5.2; PLAN react-port step 3) — {name, payload}
// arrival-order arrays, one per scenario doc 04 §5.2 cites for this script:
//   modes-room-codes.json (RUN 1 — bot A's log, the room CREATOR: the only
//     socket carrying room:created {code} (the code's origin) plus paired +
//     turn:start; the 'not-found'/'full' room:error probes (bots C/D) and the
//     rejoin room:snapshot land on separate sockets BY PROTOCOL DESIGN —
//     errors go only to the failing joiner, the snapshot only to the
//     reconnecting identity — so they cannot merge into a one-client fixture;
//     their behavior stays asserted by the unchanged checks above),
//   modes-pause-resume.json (RUN 2 — the seat-adaptive drawerBot's log, the
//     REMAINING player: room:paused on every disconnect (both variants), the
//     game:resumed copies, the live game:stroke relay, the correct-guess
//     resolution, and the game:leave destroy trigger (a) it executes; the
//     both-gone destroy branch (b) is SILENT — its proof is the fresh bots'
//     room:error 'not-found' on the E/H sockets, not a drawer-side event).
// The bot logs are append-only (waitFor marks entries consumed, never
// splices — same design as smoke.mjs's record() `all` mirror). Captured
// ONCE, committed, never regenerated mid-port (PLAN rules); the coverage
// checks at each dump site are additive and DUMP-only — the plain run's
// assertions are unchanged with or without the flag.
//
// Prints MODES-OK only when ALL assertions pass (BOTH runs); exit 0 on
// success, non-zero + reason on failure.
//
// Usage: node scripts/smoke-modes.js

import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HOST = '127.0.0.1'
const PORT = 3000 // server/index.js hardcodes this (locked, Cross-step notes)
const TIMER_SECONDS = 30 // timer:set value -> timed game
const ROUND_ADVANCE_MS = '200' // handlers.js startGame env knob — fast round-end advance
const COUNTRY_CODE = 'AD' // valid entry of shared/countries.js COUNTRIES (profile:set)
const OVERALL_DEADLINE_MS = 90_000 // hard guard: never hang (BOTH runs — step 14)
const STEP_TIMEOUT_MS = 15_000 // per-event wait
const SPAWN_WAIT_MS = 15_000 // server listen wait
const STROKE_SPACING_MS = 70 // rate-limiter-friendly stroke spacing (smoke-async)
const REJOIN_WAIT_MS = 1_200 // "no second paired" observation window (RUN 1 D)

// pairing.js locked room-code alphabet + the handler's ROOM_CODE_RE mirror —
// used to build a WELL-FORMED but unknown code for the 'not-found' probe.
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const ROOM_CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/

const results = [] // {ok, label}
const bots = []
let child = null
let childOut = ''
let childDied = null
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

// Spawn a FRESH server child for a run and wait for it to listen. The port
// guard refuses to run if something already holds the port (orphan guard —
// index.js hardcodes PORT 3000, the PORT env is NOT wired).
async function spawnServer(label) {
  if (await portInUse(PORT)) failNow(`port ${PORT} already in use — refusing to run`)
  childDied = null
  childOut = ''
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
  child.on('exit', (code, signal) => {
    childDied = { code, signal }
  })
  // wait for it to listen (TCP probe)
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
  console.log(`[${label}] server listening on ${HOST}:${PORT} (child pid ${child.pid})`)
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

// A handful of light taps (~70ms spacing; rate-limiter friendly). Sync games:
// every valid tap broadcasts a live game:stroke echo AND is recorded under
// <code>:rec (async-play step 9b tap — sync included). (smoke-async.js pattern.)
async function drawStrokes(bot, count) {
  let last = null
  for (let i = 0; i < count; i += 1) {
    const x = Number((0.2 + 0.6 * ((i % 7) / 6)).toFixed(3))
    const y = Number((0.5 + 0.3 * Math.sin(i * 0.9)).toFixed(3))
    bot.socket.emit('game:stroke', { x, y, last, color: '#123456', size: 3 })
    last = { x, y }
    await sleep(STROKE_SPACING_MS)
  }
}

// DUMP_FIXTURES=1 (PLAN react-port step 3, doc 04 §5.2): write one bot's
// ordered server→client log as a scenario fixture — a {name, payload} array.
// bot.log is ALREADY the append-only ordered mirror (the smoke.mjs record()
// `all` pattern: entries are pushed as they arrive and never spliced; the
// `consumed` flag is waitFor bookkeeping only), so it is the fixture source
// directly — even for a socket the scenario has closed (the log array
// outlives the socket). The dump is env-gated and the coverage checks at
// each call site are additive + DUMP-only — a plain run's assertions are
// untouched. Captured ONCE, committed, never regenerated mid-port (PLAN
// rules). Returns the written entries so each call site can assert coverage.
async function dumpFixture(bot, filename) {
  const dir = path.join(ROOT, 'scripts', 'fixtures')
  await mkdir(dir, { recursive: true })
  const entries = bot.log.map((e) => ({ name: e.event, payload: e.payload }))
  await writeFile(path.join(dir, filename), `${JSON.stringify(entries, null, 2)}\n`)
  console.log(`fixture: wrote scripts/fixtures/${filename} (${entries.length} events, bot ${bot.name})`)
  return entries
}

// ---- RUN 1 — mode flows (step 13; assertions unchanged) ----
async function run1(io) {
  console.log('\n=== RUN 1 — mode flows: async room by code + rejoin + room:error ===')
  await spawnServer('run1')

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

  // ---- E2. a third bot joining the FULL room → 'full' (RUNS BEFORE D:
  // pairing.js leave() frees the disconnecting drawer's pairing slot, so
  // the room is only FULL while the intact pair holds both slots — this
  // seat-independent probe must land before section D closes the drawer).
  // The handler's games-map scan confirms the code is live.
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

  // ---- D. code-based rejoin: the DRAWER's SAME deviceId + identify →
  //         snapshot, then room:join short-circuits (NO second paired) ----
  // SMOKE SEAT RULE: the rejoin carries the DRAWER's identity — the first
  // drawer is RANDOM per game, so hardcoding either bot's deviceId breaks
  // half the runs (re-keying the wrong slot orphans the other bot).
  drawerBot.socket.close()
  await sleep(250) // let the async disconnect branch land (entry/record stay)
  const rejoinBot = await connectBot(
    io,
    `${drawerIsA ? 'A2' : 'B2'}`,
    drawerBot.username,
    drawerBot.deviceId
  )
  rejoinBot.socket.emit('player:identify', { deviceId: drawerBot.deviceId })
  const snap = (
    await waitFor(
      rejoinBot,
      'room:snapshot',
      (p) => p?.mode === 'async',
      STEP_TIMEOUT_MS,
      'room:snapshot'
    )
  ).payload
  check(
    'D: rejoin — drawer reconnects with the SAME deviceId + identify → room:snapshot {mode:"async", role:"drawer", code}',
    snap?.mode === 'async' && snap?.role === 'drawer' && snap?.code === roomCode,
    JSON.stringify(snap)?.slice(0, 220)
  )
  // Refresh the profile/timer prefs (the snapshot above needed no profile —
  // identify restored it via deviceProfiles, X7 — but room:join gates on one).
  rejoinBot.socket.emit('profile:set', { username: drawerBot.username, countryCode: COUNTRY_CODE })
  rejoinBot.socket.emit('timer:set', { seconds: TIMER_SECONDS })
  rejoinBot.socket.emit('room:join', { code: roomCode })
  await sleep(REJOIN_WAIT_MS)
  const pairedSeen = rejoinBot.log.filter((e) => e.event === 'paired')
  const errSeen = rejoinBot.log.filter((e) => e.event === 'room:error')
  check(
    `D: rejoin — room:join {code} → NO second paired (and no room:error) within the ${REJOIN_WAIT_MS}ms window`,
    pairedSeen.length === 0 && errSeen.length === 0,
    `paired=${pairedSeen.length}, room:error=${JSON.stringify(errSeen.map((e) => e.payload))}`
  )

  // ---- E1. join failure: well-formed but unknown code → 'not-found'.
  // The probe code differs from the live room code in its first character
  // (guaranteed distinct, still matches ROOM_CODE_RE so pairing is actually
  // consulted).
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

  // ---- hygiene ----
  await sleep(300) // grace: let any stray event land
  check(
    'hygiene: no profile:error / timer:error across the main-flow bots (A/B/rejoin)',
    ![...A.log, ...B.log, ...rejoinBot.log].some(
      (e) => e.event === 'profile:error' || e.event === 'timer:error'
    )
  )
  check(
    'hygiene: no stray room:error on the main-flow bots (A/B/rejoin) — only C/D may see one',
    ![...A.log, ...B.log, ...rejoinBot.log].some((e) => e.event === 'room:error')
  )

  // DUMP_FIXTURES=1 (PLAN react-port step 3, doc 04 §5.2): room-code flows +
  // errors fixture. Source = bot A — the room CREATOR: its log is the only
  // one carrying room:created {code} (the code's origin) and is a superset of
  // every other main-flow bot's log (B lacks room:created; if A is the
  // guesser it also carries the room:updated seal). The room:error probes
  // (C: 'not-found', D: 'full') and the rejoin room:snapshot land on
  // separate sockets by protocol design and cannot merge into a one-client
  // fixture — their behavior stays asserted by the unchanged checks above.
  if (process.env.DUMP_FIXTURES === '1') {
    const entries = await dumpFixture(A, 'modes-room-codes.json')
    check(
      'fixture: room:created {code} present (creator A — the room-code origin)',
      entries.some((e) => e.name === 'room:created' && e.payload?.code === roomCode)
    )
    check(
      'fixture: paired carries the same room code (X5)',
      entries.some((e) => e.name === 'paired' && e.payload?.code === roomCode)
    )
    check(
      'fixture: turn:start present (seat role read from the payload)',
      entries.some(
        (e) => e.name === 'turn:start' &&
          (e.payload?.role === 'drawer' || e.payload?.role === 'guesser')
      )
    )
  }
}

// ---- RUN 2 — sync pause/resume + destroy triggers (step 14) ----
async function run2(io) {
  console.log('\n=== RUN 2 — sync pause/resume + destroy triggers (fresh child) ===')
  await spawnServer('run2')

  const A = await connectBot(io, 'A', 'SmokeA')
  const B = await connectBot(io, 'B', 'SmokeB')
  await identifyAndProfile(A)
  await identifyAndProfile(B)

  // ---- R2-1. sync pair: room:create {mode:'sync'} + room:join → paired ----
  A.socket.emit('room:create', { mode: 'sync' })
  const created = (await waitFor(A, 'room:created', null, STEP_TIMEOUT_MS, 'run2 room:created')).payload
  const syncCode = created?.code
  check(
    'run2: room:create {mode:"sync"} → room:created with a 5-char room code',
    typeof syncCode === 'string' && ROOM_CODE_RE.test(syncCode),
    JSON.stringify(created)
  )
  if (typeof syncCode !== 'string') failNow('run2: no room code — cannot continue')

  B.socket.emit('room:join', { code: syncCode })
  const pairedA = (await waitFor(A, 'paired', null, STEP_TIMEOUT_MS, 'run2 paired A')).payload
  const pairedB = (await waitFor(B, 'paired', null, STEP_TIMEOUT_MS, 'run2 paired B')).payload
  check(
    'run2: A+B pair SYNC → paired on BOTH sides WITH the matching code (X5)',
    pairedA?.code === syncCode &&
      pairedB?.code === syncCode &&
      pairedA?.you?.id === A.socket.id &&
      pairedA?.opponent?.username === 'SmokeB' &&
      pairedB?.you?.id === B.socket.id &&
      pairedB?.opponent?.username === 'SmokeA',
    JSON.stringify({ pairedA, pairedB })?.slice(0, 220)
  )

  // ---- SMOKE SEAT RULE: roles from turn:start; the word stays in script
  //      memory (out-of-band — the guesser never sees it on the wire). ----
  const tsA = (await waitFor(A, 'turn:start', null, STEP_TIMEOUT_MS, 'run2 turn:start A')).payload
  const tsB = (await waitFor(B, 'turn:start', null, STEP_TIMEOUT_MS, 'run2 turn:start B')).payload
  const drawerIsA = tsA?.role === 'drawer'
  const drawerBot = drawerIsA ? A : B
  const guesserBot = drawerIsA ? B : A
  const word = (drawerIsA ? tsA : tsB)?.word
  check(
    `run2: SMOKE SEAT RULE — the ${drawerIsA ? 'A' : 'B'} seat is the drawer (role read from turn:start); word kept out-of-band`,
    typeof word === 'string' && word.length > 0,
    JSON.stringify(drawerIsA ? tsA : tsB)?.slice(0, 140)
  )
  console.log(
    `[SEATS] run2 round-1 drawer = bot ${drawerIsA ? 'A' : 'B'}, ` +
      `guesser = bot ${drawerIsA ? 'B' : 'A'} (random first drawer — flow adapts)`
  )

  // ---- R2-2. sync proof: live game:stroke echo to the guesser ----
  await drawStrokes(drawerBot, 5)
  await sleep(150) // let the last echoes land before counting
  const guesserEchoes = guesserBot.log.filter((e) => e.event === 'game:stroke')
  check(
    'run2: sync proof — the guesser receives LIVE game:stroke echoes of the drawer strokes',
    guesserEchoes.length >= 5 &&
      guesserEchoes.every((e) => e.payload?.from === drawerBot.socket.id),
    `${guesserEchoes.length} echo(es)`
  )

  // ---- R2-3. guesser closes → the remaining player gets room:paused ----
  const guesserName = guesserBot.name
  const guesserUsername = guesserBot.username
  guesserBot.socket.close()
  const paused1 = (
    await waitFor(
      drawerBot,
      'room:paused',
      (p) => p?.code === syncCode && p?.username === guesserUsername,
      STEP_TIMEOUT_MS,
      'run2 room:paused #1'
    )
  ).payload
  check(
    `run2: guesser closes → the remaining player receives room:paused {code, username:"${guesserUsername}"}`,
    paused1?.code === syncCode && paused1?.username === guesserUsername,
    JSON.stringify(paused1)
  )

  // ---- R2-4. X4 fence: strokes while paused produce NO echo ----
  // The handler returns BEFORE the broadcast, so no game:stroke lands on any
  // live socket (the drawer's own log is the observable witness — broadcast
  // carries the drawer copy too).
  const strokesAtPause = drawerBot.log.filter((e) => e.event === 'game:stroke').length
  await drawStrokes(drawerBot, 4)
  await sleep(200)
  const strokesAfterPause = drawerBot.log.filter((e) => e.event === 'game:stroke').length
  check(
    'run2: X4 fence — further strokes while paused produce NO game:stroke echo',
    strokesAfterPause === strokesAtPause,
    `before=${strokesAtPause}, after=${strokesAfterPause}`
  )

  // ---- R2-5. guesser reconnects (SAME deviceId) + identify → game:resumed
  //         to BOTH (identity resume — the shared step-6/7 path) ----
  const G2 = await connectBot(io, `${guesserName}2`, guesserUsername, guesserBot.deviceId)
  G2.socket.emit('player:identify', { deviceId: guesserBot.deviceId })
  const resDrawer = (
    await waitFor(drawerBot, 'game:resumed', null, STEP_TIMEOUT_MS, 'run2 game:resumed (drawer)')
  ).payload
  const resGuesser = (
    await waitFor(G2, 'game:resumed', null, STEP_TIMEOUT_MS, 'run2 game:resumed (guesser)')
  ).payload
  check(
    'run2: guesser reconnects (same deviceId) + identify → BOTH bots receive game:resumed',
    !!resDrawer && !!resGuesser && resDrawer?.code === syncCode && resGuesser?.code === syncCode,
    JSON.stringify({ resDrawer, resGuesser })?.slice(0, 220)
  )
  check(
    'run2: game:resumed — the DRAWER copy carries the word + segments; the guesser copy is word-free + segments',
    resDrawer?.word === word &&
      Array.isArray(resDrawer?.segments) &&
      resDrawer.segments.length >= 5 &&
      !!resGuesser &&
      !('word' in resGuesser) &&
      !JSON.stringify(resGuesser).includes(String(word)) &&
      Array.isArray(resGuesser?.segments) &&
      resGuesser.segments.length >= 5,
    `drawerWord=${resDrawer?.word === word}, drawerSegs=${resDrawer?.segments?.length}, guesserSegs=${resGuesser?.segments?.length}`
  )

  // ---- R2-6. play resumes: new strokes echo + correct guess resolves ----
  await drawStrokes(drawerBot, 3)
  const echo2 = (
    await waitFor(
      G2,
      'game:stroke',
      (s) => s?.from === drawerBot.socket.id,
      STEP_TIMEOUT_MS,
      'run2 post-resume stroke echo'
    )
  ).payload
  check(
    'run2: play resumes — new strokes echo live to the reconnected guesser',
    !!echo2 && echo2?.from === drawerBot.socket.id,
    JSON.stringify(echo2)?.slice(0, 140)
  )
  // Correct guess — the word comes from SCRIPT MEMORY (captured from the
  // drawer's turn:start), never from the wire.
  G2.socket.emit('game:guess', { text: word })
  const gg = (
    await waitFor(drawerBot, 'game:guess', (g) => g?.correct === true, STEP_TIMEOUT_MS, 'run2 correct guess relay')
  ).payload
  const turnEnd = (
    await waitFor(
      drawerBot,
      'turn:end',
      (p) => p?.reason === 'correct' && p?.guesserCorrect === true,
      STEP_TIMEOUT_MS,
      'run2 turn:end (correct)'
    )
  ).payload
  check(
    'run2: correct guess (word from script memory) → game:guess correct:true + turn:end {reason:"correct", guesserCorrect:true}',
    gg?.correct === true && !!turnEnd,
    JSON.stringify({ gg, turnEnd: turnEnd && { reason: turnEnd.reason, final: turnEnd.final, nextRound: turnEnd.nextRound } })?.slice(0, 220)
  )

  // ---- R2-7. destroy trigger (a): guesser closes again → room:paused, then
  //         game:leave (Home — UNFENCED) destroys the game ----
  G2.socket.close()
  const paused2 = (
    await waitFor(
      drawerBot,
      'room:paused',
      (p) => p?.code === syncCode && p?.username === guesserUsername,
      STEP_TIMEOUT_MS,
      'run2 room:paused #2'
    )
  ).payload
  check(
    'run2: destroy trigger (a) — guesser closes again → room:paused again',
    paused2?.code === syncCode && paused2?.username === guesserUsername,
    JSON.stringify(paused2)
  )

  drawerBot.socket.emit('game:leave') // Home while paused — UNFENCED (A3 trigger a)
  await sleep(250) // let the destroy land
  // Proof: the code is gone — a fresh bot joining it gets 'not-found'.
  const E = await connectBot(io, 'E', 'SmokeE')
  E.socket.emit('profile:set', { username: 'SmokeE', countryCode: COUNTRY_CODE })
  await sleep(150)
  E.socket.emit('room:join', { code: syncCode })
  const nf1 = (
    await waitFor(
      E,
      'room:error',
      (p) => p?.reason === 'not-found',
      STEP_TIMEOUT_MS,
      'run2 room:error not-found (leave-destroy)'
    )
  ).payload
  check(
    "run2: game:leave (Home) while paused destroys the game → fresh room:join → room:error 'not-found'",
    nf1?.reason === 'not-found',
    JSON.stringify(nf1)
  )

  // ---- R2-8. both-gone variant: a SECOND sync pair (the remaining player
  //         re-hosts) → pause → reconnect (resume) → pause again → BOTH
  //         sockets close (the destroy branch — silent) → 'not-found'. ----
  drawerBot.socket.emit('room:create', { mode: 'sync' })
  const created2 = (await waitFor(drawerBot, 'room:created', null, STEP_TIMEOUT_MS, 'run2b room:created')).payload
  const syncCode2 = created2?.code
  check(
    'run2 (both-gone): the remaining player re-hosts → room:create {mode:"sync"} → room:created',
    typeof syncCode2 === 'string' && ROOM_CODE_RE.test(syncCode2),
    JSON.stringify(created2)
  )
  if (typeof syncCode2 !== 'string') failNow('run2: no second room code — cannot continue')

  const F = await connectBot(io, 'F', 'SmokeF')
  await identifyAndProfile(F)
  F.socket.emit('room:join', { code: syncCode2 })
  const pairedA2 = (await waitFor(drawerBot, 'paired', null, STEP_TIMEOUT_MS, 'run2b paired host')).payload
  const pairedF2 = (await waitFor(F, 'paired', null, STEP_TIMEOUT_MS, 'run2b paired guest')).payload
  check(
    'run2 (both-gone): F joins the second room → paired on BOTH sides with the matching code',
    pairedA2?.code === syncCode2 &&
      pairedF2?.code === syncCode2 &&
      pairedA2?.you?.id === drawerBot.socket.id &&
      pairedF2?.you?.id === F.socket.id,
    JSON.stringify({ pairedA2, pairedF2 })?.slice(0, 220)
  )

  const tsH = (await waitFor(drawerBot, 'turn:start', null, STEP_TIMEOUT_MS, 'run2b turn:start host')).payload
  const tsF = (await waitFor(F, 'turn:start', null, STEP_TIMEOUT_MS, 'run2b turn:start guest')).payload
  const hostIsDrawer = tsH?.role === 'drawer'
  const drawer2 = hostIsDrawer ? drawerBot : F
  const guesser2 = hostIsDrawer ? F : drawerBot
  const word2 = (hostIsDrawer ? tsH : tsF)?.word
  check(
    'run2 (both-gone): roles read from turn:start (SMOKE SEAT RULE — never hardcoded)',
    typeof word2 === 'string' && word2.length > 0,
    JSON.stringify(hostIsDrawer ? tsH : tsF)?.slice(0, 140)
  )

  // pause #1 — the guesser closes
  guesser2.socket.close()
  const pausedV1 = (
    await waitFor(
      drawer2,
      'room:paused',
      (p) => p?.code === syncCode2 && p?.username === guesser2.username,
      STEP_TIMEOUT_MS,
      'run2b room:paused #1'
    )
  ).payload
  check(
    'run2 (both-gone): guesser closes → room:paused {code, username} to the remaining player',
    pausedV1?.code === syncCode2 && pausedV1?.username === guesser2.username,
    JSON.stringify(pausedV1)
  )

  // reconnect → resume #2 (the same identity path as R2-5)
  const G3 = await connectBot(io, `${guesser2.name}2`, guesser2.username, guesser2.deviceId)
  G3.socket.emit('player:identify', { deviceId: guesser2.deviceId })
  const resV1 = (
    await waitFor(drawer2, 'game:resumed', null, STEP_TIMEOUT_MS, 'run2b game:resumed (drawer)')
  ).payload
  const resV2 = (
    await waitFor(G3, 'game:resumed', null, STEP_TIMEOUT_MS, 'run2b game:resumed (guesser)')
  ).payload
  check(
    'run2 (both-gone): reconnect + identify → game:resumed to BOTH (resume #2)',
    !!resV1 && !!resV2 && resV1?.code === syncCode2 && resV2?.code === syncCode2,
    JSON.stringify({ resV1, resV2 })?.slice(0, 220)
  )

  // pause #2 — the guesser closes AGAIN (the game is now paused with both
  // players accounted for; the NEXT disconnect is the destroy branch)
  G3.socket.close()
  const pausedV2 = (
    await waitFor(
      drawer2,
      'room:paused',
      (p) => p?.code === syncCode2 && p?.username === guesser2.username,
      STEP_TIMEOUT_MS,
      'run2b room:paused #2'
    )
  ).payload
  check(
    'run2 (both-gone): guesser closes again → room:paused again',
    pausedV2?.code === syncCode2 && pausedV2?.username === guesser2.username,
    JSON.stringify(pausedV2)
  )

  // BOTH sockets close → the A3(b) destroy branch (silent — no emit; the
  // fresh join below is the proof).
  drawer2.socket.close()
  await sleep(300) // let the destroy branch land

  const H = await connectBot(io, 'H', 'SmokeH')
  H.socket.emit('profile:set', { username: 'SmokeH', countryCode: COUNTRY_CODE })
  await sleep(150)
  H.socket.emit('room:join', { code: syncCode2 })
  const nf2 = (
    await waitFor(
      H,
      'room:error',
      (p) => p?.reason === 'not-found',
      STEP_TIMEOUT_MS,
      'run2b room:error not-found (both-gone)'
    )
  ).payload
  check(
    "run2 (both-gone): BOTH sockets closed → game destroyed → fresh room:join → room:error 'not-found'",
    nf2?.reason === 'not-found',
    JSON.stringify(nf2)
  )

  // ---- hygiene ----
  await sleep(300) // grace: let any stray event land
  check(
    'run2 hygiene: no profile:error / timer:error across the RUN 2 bots',
    !bots.some((e) => e.log.some((ev) => ev.event === 'profile:error' || ev.event === 'timer:error'))
  )

  // DUMP_FIXTURES=1 (PLAN react-port step 3, doc 04 §5.2): sync pause/resume
  // + destroy triggers fixture. Source = drawerBot — the seat-adaptive
  // REMAINING player: the only socket that receives room:paused on EVERY
  // disconnect (both variants), the drawer game:resumed copy (word +
  // segments), the live game:stroke relay, the correct-guess resolution, and
  // that executes the game:leave destroy trigger (a). The both-gone destroy
  // branch (b) is SILENT — its proof is the fresh bots' room:error 'not-found'
  // (E/H sockets), not a drawer-side event. drawerBot's log spans BOTH
  // variants (it re-hosts game 2), so room:created is >= 1, not 2: if B was
  // the game-1 drawer, A created game 1 and only game 2's room:created lands
  // on this log.
  if (process.env.DUMP_FIXTURES === '1') {
    const entries = await dumpFixture(drawerBot, 'modes-pause-resume.json')
    const count = (n) => entries.filter((e) => e.name === n).length
    check(
      'fixture: room:created present (the both-gone variant re-hosts)',
      count('room:created') >= 1
    )
    check(
      'fixture: room:paused on every disconnect (expect 4: 2 per variant)',
      count('room:paused') >= 2
    )
    check(
      'fixture: game:resumed on both resumes (expect 2)',
      count('game:resumed') >= 2
    )
    check(
      'fixture: game:stroke relay present (sync proof + post-resume; expect 8)',
      count('game:stroke') >= 8
    )
    check(
      'fixture: turn:end {reason:"correct"} resolves the resumed round',
      entries.some(
        (e) => e.name === 'turn:end' &&
          e.payload?.reason === 'correct' &&
          e.payload?.guesserCorrect === true
      )
    )
  }
}

async function main() {
  overallTimer = setTimeout(
    () => failNow(`overall deadline (${OVERALL_DEADLINE_MS}ms) exceeded`),
    OVERALL_DEADLINE_MS
  )

  // socket.io-client (dynamic import with default fallback)
  const mod = await import('socket.io-client')
  const io = mod.io ?? mod.default?.io
  if (typeof io !== 'function') throw new SmokeError('socket.io-client: no io export found')

  await run1(io)
  await finish() // close RUN 1 sockets, kill the child, wait for the port to free
  bots.length = 0
  child = null
  childOut = ''
  childDied = null

  await run2(io)
  await finish()

  clearTimeout(overallTimer)
  const failed = results.filter((r) => !r.ok)
  if (failed.length) {
    console.error(`\n${failed.length} assertion(s) FAILED`)
    for (const f of failed) console.error(`  - ${f.label}`)
    process.exit(1)
  }
  console.log('\nMODES-OK')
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