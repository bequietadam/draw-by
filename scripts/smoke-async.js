// scripts/smoke-async.js — PLAN-async-play step 14: async Bundle-A loop smoke.
// (PLAN-game-modes step 3: RUN 1/RUN 2 re-pointed at EXPLICIT-async pairing —
//  match:quick {mode:'async'} — no dependency on the 9b conversion.)
//
// Two runs against self-spawned server children (fresh child PER RUN, port 3000,
// ROUND_ADVANCE_MS=200 env), driven by socket.io-client bots:
//
//   ROLE-ADAPTIVE SEATS (step 14 retry 2): the round-1 drawer is RANDOM
//   (rules.js createGame has no seed wiring; drawerPick < 0.5 ? 0 : 1). The
//   script reads each bot's turn:start payload (role/word — the smoke-sync
//   pattern) and runs the flow against the ADAPTED roles: the drawer bot draws
//   + submits, the guesser bot closes/reconnects/guesses. The observed seat
//   order is logged per run ([SEATS] lines).
//
//   RUN 1 (ASYNC-OK) — the Bundle A loop, EXPLICIT-async entry (game-modes
//   step 3: NO dependency on the 9b conversion):
//     - A+B pair via `match:quick {mode:'async'}` (A queues first ->
//       deterministic players[0] seat): the game is async FROM MATCH TIME
//       (startGame 8b branch, X8 — asyncRooms-marked, no GameRoom, no
//       conversion ever runs).
//     - drawerBot draws ALL strokes — every tap is recorded under <code>:rec
//       by the async game:stroke gate AND echoed back to the DRAWER only
//       (step 15a sender-only game:stroke echo — the async drawer's own
//       canvas feedback; the guesser still receives ZERO live echoes and
//       sees the strokes via the seal's room:updated / snapshot `segments`).
//       The guesser stays online through the drawing phase so the echo
//       contract is observable on both seats (step 15a assertions).
//     - guesserBot.close() -> the async disconnect branch is NON-DESTRUCTIVE
//       (presence out; profile, games entry and the room record stay). No
//       event goes to drawerBot.
//     - drawerBot game:submit (no payload; async-only seal).
//     - guesserBot reconnects (fresh socket, SAME deviceId) + identify/profile
//       -> room:snapshot (guesser copy: phase='guessing', deadline=null,
//       segments>=1, NO word).
//     - guesserBot game:startRound (no payload) -> room:updated
//       {guessStarted, endsAt ~+30s}.
//     - guesserBot game:guess {text: word} (word via script memory, out-of-band)
//       -> correct echo -> round resolves: phase still 'playing' (round 1 of N)
//       -> targeted turn:start copies (SEAT SWAP, rules.js advance: the round-1
//       guesser becomes the round-2 DRAWER WITH the new word; the round-1
//       drawer becomes the round-2 guesser WITHOUT word).
//     - SCORE PROOF: the async wire carries no score at the turn:start seam, so
//       the guesser bot reconnects once more (third connection) -> snapshot
//       carries the resolved record: exactly one score entry in [5,
//       TIMER_SECONDS] + segments empty (D-2 :rec truncate at resolution).
//
//   RUN 2 (ASYNC-TIMEOUT-OK) — deadline expiry auto-resolution:
//     - Fresh child; same EXPLICIT-async entry + role-adapted flow: the
//       guesser goes offline while the drawer draws (non-destructive async
//       disconnect), the seal lands, then the guesser reconnects and arms
//       game:startRound (endsAt = +30s).
//     - guesserBot.close() -> ABSENT mid-guess-window (drawerBot stays online).
//     - endsAt passes -> the periodic store sweeper (index.js onSweep ->
//       sweepDeadlines -> handlers.sweepResolve, step 17; roomStore sweep every
//       60s) truncates :rec and notifies online clients: drawerBot receives the
//       targeted turn:start round-2 copy (post-swap GUESSER, no word) —
//       real-time wait, RESOLVE_TIMEOUT_MS budget.
//     - STEP 15f (out-of-plan): the sweep resolution ALSO broadcasts the
//       ASYNC-only `round:end` {reason:'timeout', word} note to BOTH players
//       BEFORE the resolution notify. The guesser is ABSENT here, so the proof
//       is the online drawer's log: round:end arrives BEFORE the resolution
//       event (turn:start round 2 / game:end) and carries the round-1 word.
//     - The absent bot reconnects -> the snapshot expectations follow the
//       ACTUAL post-swap seat: the round-1 guesser is the round-2 DRAWER (word
//       present; a post-swap guesser would instead show NO word + D-4 waiting,
//       endsAt null until startRound) with segments EMPTY (sweepResolve
//       truncated :rec).
//
//   RUN 3 (ASYNC-AUTOSEAL-OK, step 15e out-of-plan) — DRAWING-phase expiry
//   AUTO-SEALS (the NEW semantics; run 2's GUESS-phase expiry test is
//   UNCHANGED):
//     - Fresh child; same EXPLICIT-async entry + role-adapted flow: the drawer
//       draws a few strokes and NEVER submits; the guesser stays ONLINE
//       through the drawing phase.
//     - The drawing deadline expires -> the periodic store sweeper AUTO-SEALS
//       the recording (identical to game:submit): the guesser receives
//       room:updated {phase:'guessing', segments>=1, guessStarted=false,
//       endsAt null} and NO seat-swap turn:start arrives on either bot (the
//       drawer gets no room:updated — submit seals notify the guesser only).
//     - The guesser then starts the round (D-4) and guesses correctly -> the
//       EXISTING resolution path resolves the round (turn:start round 2 +
//       seat swap via rules.js advance).
//     - STEP 15f (out-of-plan): the correct-guess resolution ALSO broadcasts
//       the ASYNC-only `round:end` {reason:'correct', word, guesserUsername}
//       note to BOTH players BEFORE the round-2 turn:start copies — asserted
//       on both bots (payload + log ordering).
//
// BYTES/ROUND: each run logs the JSON byte length of the snapshot `segments`
// (doc 01 §2.1 sanity check). The smoke's strokes are a handful of light taps —
// far lighter than a busy 60s round (40-180 KB estimate); density is noted, and
// no rate limiters are tripped to force size.
//
// Guards: overall hard deadline, per-event waits, SIGTERM+SIGKILL child guards on
// EVERY exit path + process.on('exit'), port probe before every spawn, port-free
// wait between runs. The script never hangs and never leaves an orphan server.
//
// DUMP_FIXTURES=1 additionally writes ONE fixture PER RUN to
// scripts/fixtures/ (doc 04 §5.2; PLAN react-port step 2) — {name, payload}
// arrival-order arrays, one per async scenario:
//   async-seal-reconnect.json (run 1 — the RECONNECTED guesser's log: seal
//     proof snapshot → startRound ack → correct-guess echo → seat swap),
//   async-timeout.json (run 2 — the ONLINE drawer's log: timeout sweep
//     resolution + the round:end {reason:timeout} ordering),
//   async-autoseal.json (run 3 — the ONLINE guesser's log: drawing-phase
//     auto-seal → startRound ack → round:end {reason:correct} → seat swap).
// The bot logs are append-only (waitFor marks entries consumed, never
// splices — same design as smoke.mjs's record() `all` mirror). Captured
// ONCE, committed, never regenerated mid-port (PLAN rules); the coverage
// checks at each dump site are additive and DUMP-only — the plain run's
// assertions are unchanged with or without the flag.
//
// Usage: node scripts/smoke-async.js

import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HOST = '127.0.0.1'
const PORT = 3000 // server/index.js hardcodes this
const TIMER_SECONDS = 30 // timer:set value -> timed game; guess scores remaining seconds
const ROUND_ADVANCE_MS = '200' // handlers.js startGame env knob (sync path only; harmless here)
const COUNTRY_CODE = 'AD' // valid shared/countries.js entry (required by profile:set)
const OVERALL_DEADLINE_MS = 240_000 // hard guard: never hang (run1 ~12s + run2 ~40-80s + run3 ~35-70s)
const STEP_TIMEOUT_MS = 15_000 // per-event wait
const RESOLVE_TIMEOUT_MS = 80_000 // run 2: endsAt (30s) + periodic-sweeper interval budget
const AUTOSEAL_TIMEOUT_MS = 70_000 // run 3: drawing endsAt (30s) + periodic-sweeper interval (60s) budget
const SPAWN_WAIT_MS = 15_000 // server listen wait
const STROKE_SPACING_MS = 70 // rate-limiter-friendly tap spacing

const results = [] // {ok, label}
const bots = [] // all sockets ever created (finish() closes them all)
const children = [] // every server child ever spawned (exit guard SIGKILLs survivors)
let childOut = '' // tail buffer of the CURRENT child's output (diagnostics)
let overallTimer = null

const deviceIdFor = (name) => `smoke-device-${name}`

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
  for (const c of children) {
    try {
      if (c.exitCode === null && c.signalCode === null) c.kill('SIGTERM')
    } catch {
      /* already dead */
    }
  }
}

function killChildHard() {
  for (const c of children) {
    try {
      c.kill('SIGKILL')
    } catch {
      /* ignore */
    }
  }
}

function failNow(reason) {
  console.error(`\nFAIL: ${reason}`)
  if (childOut) {
    console.error('--- server output (tail) ---')
    console.error(childOut.slice(-2000))
  }
  killChildHard()
  process.exit(1)
}

async function finish() {
  for (const bot of bots) {
    try {
      bot.socket.close()
    } catch {
      /* ignore */
    }
  }
  killChildHard()
  await sleep(150) // let signals land before we exit
}

function portInUse(port) {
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

async function connectBot(io, name, username) {
  const socket = io(`http://${HOST}:${PORT}`, {
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  })
  const bot = { name, username, socket, log: [] }
  bots.push(bot)
  // socket.io-client v4 captures ALL incoming events via onAny() (see smoke-sync note).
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

// Spawn a FRESH server child (port probe first; output captured; early-exit detected).
async function spawnServer(label) {
  if (await portInUse(PORT)) failNow(`port ${PORT} already in use before ${label} spawn — refusing to run`)
  const c = spawn(process.execPath, [path.join('server', 'index.js')], {
    cwd: ROOT,
    env: { ...process.env, ROUND_ADVANCE_MS },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(c)
  childOut = ''
  c.stdout.on('data', (d) => {
    childOut += d
  })
  c.stderr.on('data', (d) => {
    childOut += d
  })
  let died = null
  c.on('exit', (code, signal) => {
    died = { code, signal }
  })
  const t0 = Date.now()
  while (!(await portInUse(PORT))) {
    if (died) {
      failNow(`server (${label}) exited early (code=${died.code}, signal=${died.signal})`)
    }
    if (Date.now() - t0 > SPAWN_WAIT_MS) {
      failNow(`server (${label}) did not listen on port ${PORT} within ${SPAWN_WAIT_MS}ms`)
    }
    await sleep(150)
  }
  console.log(`server (${label}) listening on ${HOST}:${PORT} (child pid ${c.pid})`)
  return c
}

// Close the run's sockets, SIGTERM the child, wait for the port to free
// (SIGKILL fallback), so the next run can spawn cleanly.
async function teardown(runBots) {
  for (const bot of runBots) {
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
}

// A handful of light taps (~70ms spacing; rate-limiter friendly). Explicit-async:
// EVERY tap is recorded under <code>:rec by the async game:stroke gate — async
// games have no live game:stroke relay to the guesser; the drawer gets a
// sender-only echo (step 15a).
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

// DUMP_FIXTURES=1 (PLAN react-port step 2, doc 04 §5.2): write one bot's
// ordered server→client log as a scenario fixture — a {name, payload} array.
// bot.log is ALREADY the append-only ordered mirror (the smoke.mjs record()
// `all` pattern: entries are pushed as they arrive and never spliced; the
// `consumed` flag is wait-matching bookkeeping only), so it is the fixture
// source directly. The dump is env-gated and the coverage checks at each call
// site are additive + DUMP-only — a plain run's assertions are untouched.
// Captured ONCE, committed, never regenerated mid-port (PLAN rules). Returns
// the written entries so each call site can assert scenario coverage.
async function dumpFixture(bot, filename) {
  const dir = path.join(ROOT, 'scripts', 'fixtures')
  await mkdir(dir, { recursive: true })
  const entries = bot.log.map((e) => ({ name: e.event, payload: e.payload }))
  await writeFile(path.join(dir, filename), `${JSON.stringify(entries, null, 2)}\n`)
  console.log(`fixture: wrote scripts/fixtures/${filename} (${entries.length} events, bot ${bot.name})`)
  return entries
}

// Identify + timer preference + profile for both bots, EXPLICIT-async quick-match
// pairing (`match:quick {mode:'async'}`),
// round-1 turn:start assertions. The round-1 drawer is RANDOM (rules.js
// createGame: drawerPick < 0.5 ? 0 : 1), so the seat is determined from the
// turn:start payloads (smoke-sync.js pattern) and the flow adapts — never
// assume A is the drawer. Returns the word via script memory (out-of-band —
// never on the guesser's wire) plus which bot is the round-1 drawer/guesser.
async function pairAndStart(io, label) {
  const runBots = []
  const A = await connectBot(io, 'A', 'SmokeA')
  const B = await connectBot(io, 'B', 'SmokeB')
  runBots.push(A, B)
  for (const bot of [A, B]) {
    bot.socket.emit('player:identify', { deviceId: deviceIdFor(bot.name) })
    bot.socket.emit('timer:set', { seconds: TIMER_SECONDS })
    bot.socket.emit('profile:set', { username: bot.username, countryCode: COUNTRY_CODE })
  }
  await sleep(200)
  for (const bot of [A, B]) {
    const err = bot.log.find((e) => e.event === 'profile:error' || e.event === 'timer:error')
    if (err) failNow(`${label}: bot ${bot.name}: ${err.event} ${JSON.stringify(err.payload)}`)
  }

  // A queues first -> deterministic players[0] seat (smoke-sync pattern).
  // Explicit-async pairing (game-modes step 3): mode 'async' -> the startGame
  // async branch from match time (X8); no conversion is involved.
  A.socket.emit('match:quick', { mode: 'async' })
  await sleep(150)
  B.socket.emit('match:quick', { mode: 'async' })

  const pairedA = (await waitFor(A, 'paired', null, STEP_TIMEOUT_MS, `${label} paired A`)).payload
  const pairedB = (await waitFor(B, 'paired', null, STEP_TIMEOUT_MS, `${label} paired B`)).payload
  check(
    `${label}: paired payloads (you/opponent ids + usernames both sides)`,
    pairedA?.you?.id === A.socket.id &&
      pairedA?.you?.username === 'SmokeA' &&
      pairedA?.opponent?.username === 'SmokeB' &&
      pairedB?.you?.id === B.socket.id &&
      pairedB?.you?.username === 'SmokeB' &&
      pairedB?.opponent?.username === 'SmokeA'
  )
  // Step 15c2 (out-of-plan): the paired payload carries the game mode — the
  // client's async waiting-note gate source (paired precedes the first
  // turn:start, so the mode is known before any async marker can exist).
  // Mode is mode — SMOKE SEAT RULE safe (no seat assumption).
  check(
    `${label}: paired payload carries mode='async' (15c2 note-gate source)`,
    pairedA?.mode === 'async' && pairedB?.mode === 'async',
    `A.mode=${JSON.stringify(pairedA?.mode)} B.mode=${JSON.stringify(pairedB?.mode)}`
  )

  const tsA = (await waitFor(A, 'turn:start', null, STEP_TIMEOUT_MS, `${label} turn:start A`)).payload
  const tsB = (await waitFor(B, 'turn:start', null, STEP_TIMEOUT_MS, `${label} turn:start B`)).payload
  // Role-adaptive seat determination (smoke-sync.js pattern): the first drawer
  // is RANDOM — read the payloads, never assume. Exactly one copy carries
  // role=drawer (with the word); the other is the guesser (NO word).
  const drawerIsA = tsA?.role === 'drawer'
  const drawerBot = drawerIsA ? A : B
  const guesserBot = drawerIsA ? B : A
  const dTs = drawerIsA ? tsA : tsB
  const gTs = drawerIsA ? tsB : tsA
  const word = dTs?.word
  check(
    `${label}: round 1 — the ${drawerIsA ? 'A' : 'B'} seat is the drawer WITH the word`,
    dTs?.role === 'drawer' && typeof word === 'string' && word.length > 0,
    JSON.stringify(dTs)?.slice(0, 140)
  )
  check(
    `${label}: round 1 — turns is a positive integer`,
    Number.isInteger(dTs?.turns) && dTs.turns >= 1,
    `turns=${dTs?.turns}`
  )
  check(
    `${label}: round 1 — the ${drawerIsA ? 'B' : 'A'} seat (guesser) has NO word`,
    gTs?.role === 'guesser' && !('word' in gTs) && !JSON.stringify(gTs).includes(String(word)),
    JSON.stringify(gTs)?.slice(0, 140)
  )
  console.log(
    `[SEATS] ${label}: round-1 drawer = bot ${drawerIsA ? 'A' : 'B'}, ` +
      `guesser = bot ${drawerIsA ? 'B' : 'A'} (random first drawer — flow adapts)`
  )
  return { A, B, word, runBots, drawerIsA, drawerBot, guesserBot }
}

// RUN 1 — Bundle A loop (ROLE-ADAPTIVE): the round-1 drawer draws (strokes
// recorded + step-15a echo assertions on both seats while the guesser is still
// online), the guesser then goes offline before the seal, reconnects ->
// room:snapshot, guesses correctly -> round resolves with score. Seats are
// read from the turn:start payloads (pairAndStart), never assumed.
async function runGuessRound(io) {
  console.log('\n=== RUN 1 — async guess round (step 15a echo assertions; guesser offline before seal; reconnect + correct guess) ===')
  await spawnServer('run1')
  const { word, runBots, drawerBot, guesserBot } = await pairAndStart(io, 'run1')
  const guesserName = guesserBot.name // 'A' or 'B' — the reconnecting identity
  const guesserUsername = guesserBot.username

  // ALL strokes ride the async game:stroke gate — recorded under <code>:rec.
  // The guesser stays ONLINE through the drawing phase (step 15a): the
  // drawer's own strokes echo back to the DRAWER only (sender-only), and the
  // guesser receives ZERO live game:stroke echoes. Seats are role-adaptive
  // (drawerBot/guesserBot read from the turn:start payloads — never assumed;
  // the random first drawer alternates per round, rules.js createGame).
  await drawStrokes(drawerBot, 13)

  const drawerEchoes = drawerBot.log.filter((e) => e.event === 'game:stroke')
  check(
    'run1: step 15a — the async drawer receives game:stroke echoes for their own strokes (>=1)',
    drawerEchoes.length >= 1 &&
      drawerEchoes.every(
        (e) =>
          e.payload?.from === drawerBot.socket.id &&
          Number.isFinite(e.payload?.x) &&
          Number.isFinite(e.payload?.y)
      ),
    `${drawerEchoes.length} echo(es)`
  )
  check(
    'run1: step 15a — the guesser receives ZERO game:stroke echoes during drawing',
    !guesserBot.log.some((e) => e.event === 'game:stroke'),
    `${guesserBot.log.filter((e) => e.event === 'game:stroke').length} echo(es)`
  )

  // The GUESSER goes offline BEFORE the seal — the async disconnect branch is
  // non-destructive (presence out; entry/profile/record/:rec stay), so the
  // game keeps running for the drawer. No conversion: the entry was async from
  // match time. No wire event goes to the drawer.
  guesserBot.socket.close()

  // The drawer submits early ("send it") — async-only, no payload -> seal
  // (subPhase 'guessing'). The guesser's reconnect snapshot below is the proof.
  drawerBot.socket.emit('game:submit')

  // The guesser reconnects: fresh socket, SAME deviceId -> identify/profile
  // trigger the fetch-on-connect snapshot for the explicit-async game.
  const G2 = await connectBot(io, guesserName, guesserUsername)
  runBots.push(G2)
  G2.socket.emit('player:identify', { deviceId: deviceIdFor(guesserName) })
  G2.socket.emit('profile:set', { username: guesserUsername, countryCode: COUNTRY_CODE })

  const snap = (await waitFor(G2, 'room:snapshot', null, STEP_TIMEOUT_MS, 'run1 G2 room:snapshot')).payload ?? {}
  check(
    'run1: snapshot = sealed guessing state (phase=guessing, deadline=null — D-4)',
    snap.phase === 'guessing' && snap.deadline === null,
    JSON.stringify(snap)?.slice(0, 200)
  )
  check(
    'run1: snapshot role=guesser round=1 turns>=1',
    snap.role === 'guesser' && snap.round === 1 && Number.isInteger(snap.turns) && snap.turns >= 1,
    JSON.stringify(snap)?.slice(0, 200)
  )
  const segs = Array.isArray(snap.segments) ? snap.segments : null
  check(
    'run1: snapshot carries the RECORDED segments (>=1)',
    Array.isArray(segs) && segs.length >= 1,
    `segments=${segs?.length}`
  )
  check(
    'run1: guesser snapshot carries NO word',
    !('word' in snap) && !JSON.stringify(snap).includes(String(word))
  )

  // BYTES/ROUND (doc 01 §2.1 sanity check): JSON byte length of the recording.
  const segJson = JSON.stringify(segs ?? [])
  const segBytes = Buffer.byteLength(segJson, 'utf8')
  const segCount = segs?.length ?? 0
  console.log(
    `[BYTES] run1 round-1 recording: ${segCount} strokes, ${segBytes} bytes ` +
      `(${segCount ? Math.round(segBytes / segCount) : 0} B/stroke avg) — light tap ` +
      `density vs doc 01 §2.1 estimate (40-180 KB per busy 60s round)`
  )

  // The guesser starts the guess round -> room:updated (guesser only) with
  // guessStarted + endsAt.
  G2.socket.emit('game:startRound')
  const ru = (await waitFor(G2, 'room:updated', null, STEP_TIMEOUT_MS, 'run1 room:updated startRound')).payload ?? {}
  check(
    `run1: startRound -> room:updated guessStarted=true + endsAt ~ now+${TIMER_SECONDS}s`,
    ru.guessStarted === true &&
      typeof ru.endsAt === 'number' &&
      ru.endsAt > Date.now() + 20_000 &&
      ru.endsAt <= Date.now() + (TIMER_SECONDS + 3) * 1000,
    JSON.stringify(ru)?.slice(0, 200)
  )
  check(
    'run1: startRound room:updated carries score array, NO word',
    Array.isArray(ru.score) && !('word' in ru) && !JSON.stringify(ru).includes(String(word)),
    JSON.stringify(ru)?.slice(0, 200)
  )

  // The guesser guesses correctly — word travels via script memory (out-of-band).
  G2.socket.emit('game:guess', { text: word })
  const echo = (await waitFor(G2, 'game:guess', (g) => g?.correct === true, STEP_TIMEOUT_MS, 'run1 correct-guess echo (G2)')).payload ?? {}
  check(
    'run1: correct-guess echo correct:true + normalized text + guesser username',
    echo.correct === true &&
      echo.username === guesserUsername &&
      echo.text === String(word).trim().toLowerCase().replace(/[^a-z]/g, ''),
    JSON.stringify(echo)?.slice(0, 200)
  )
  const echoD = (await waitFor(drawerBot, 'game:guess', (g) => g?.correct === true, STEP_TIMEOUT_MS, 'run1 correct-guess echo (drawer)')).payload
  check(
    'run1: the online drawer also receives the correct-guess broadcast',
    echoD?.correct === true && echoD?.username === guesserUsername
  )

  // Round resolves — the game is NOT over (round 1 of N) -> targeted turn:start
  // copies (D-2 :rec truncated at resolution BEFORE the notify). The SEAT SWAP
  // (rules.js advance) makes the round-1 guesser (G2) the round-2 DRAWER with the
  // new word, and the round-1 drawer (drawerBot, still online) the round-2
  // guesser WITHOUT word.
  const resG = await waitFor(
    G2,
    ['turn:start', 'game:end'],
    (p, ev) => ev === 'game:end' || p?.round === 2,
    STEP_TIMEOUT_MS,
    'run1 resolution (guesser reconnect)'
  )
  check(
    'run1: resolution -> turn:start round 2; the round-1 guesser is the NEW drawer WITH the word',
    resG.event === 'turn:start' &&
      resG.payload?.role === 'drawer' &&
      typeof resG.payload?.word === 'string' &&
      resG.payload.round === 2,
    JSON.stringify(resG.payload)?.slice(0, 200)
  )
  const resD = await waitFor(
    drawerBot,
    ['turn:start', 'game:end'],
    (p, ev) => ev === 'game:end' || p?.round === 2,
    STEP_TIMEOUT_MS,
    'run1 resolution (online drawer)'
  )
  check(
    'run1: the round-1 drawer receives the guesser copy (round 2, NO word)',
    resD.event === 'turn:start' &&
      resD.payload?.role === 'guesser' &&
      !('word' in resD.payload) &&
      !JSON.stringify(resD.payload).includes(String(word)),
    JSON.stringify(resD.payload)?.slice(0, 200)
  )

  // SCORE PROOF: the async turn:start seam carries no score — reconnect the
  // guesser once more (third connection) so the snapshot exposes the resolved
  // record's score (exactly one entry scored in [5, TIMER_SECONDS]; the other 0)
  // and the D-2 truncation (segments empty after resolution).
  G2.socket.close()
  await sleep(300)
  const G3 = await connectBot(io, guesserName, guesserUsername)
  runBots.push(G3)
  G3.socket.emit('player:identify', { deviceId: deviceIdFor(guesserName) })
  G3.socket.emit('profile:set', { username: guesserUsername, countryCode: COUNTRY_CODE })
  const snap2 = (await waitFor(G3, 'room:snapshot', null, STEP_TIMEOUT_MS, 'run1 score-check snapshot')).payload ?? {}
  const scoreArr = Array.isArray(snap2.score) ? snap2.score : []
  const scoreTotal = scoreArr.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0)
  check(
    'run1: post-resolution snapshot round=2; score = exactly one entry in [5, TIMER_SECONDS]',
    snap2.round === 2 &&
      scoreArr.length === 2 &&
      scoreArr.every((s) => Number.isInteger(s) && s >= 0) &&
      scoreArr.filter((s) => s > 0).length === 1 &&
      scoreTotal >= 5 &&
      scoreTotal <= TIMER_SECONDS,
    JSON.stringify(snap2.score)
  )
  check(
    'run1: D-2 truncation — segments empty after resolution',
    Array.isArray(snap2.segments) && snap2.segments.length === 0,
    `segments=${snap2.segments?.length}`
  )

  // DUMP_FIXTURES=1 (doc 04 §5.2): async-seal-reconnect fixture. Source =
  // the RECONNECTED guesser (G2): its ordered log carries the seal's effect
  // (room:snapshot — sealed guessing state), the startRound ack (room:updated
  // guessStarted=true), the correct-guess echo, and the SEAT SWAP (turn:start
  // round 2 — G2 is the new drawer WITH the word).
  if (process.env.DUMP_FIXTURES === '1') {
    const entries = await dumpFixture(G2, 'async-seal-reconnect.json')
    check(
      'fixture async-seal-reconnect: reconnect snapshot present (room:snapshot, sealed guessing)',
      entries.some((e) => e.name === 'room:snapshot' && e.payload?.phase === 'guessing' && e.payload?.deadline === null)
    )
    check(
      'fixture async-seal-reconnect: startRound ack present (room:updated guessStarted=true)',
      entries.some((e) => e.name === 'room:updated' && e.payload?.guessStarted === true)
    )
    check(
      'fixture async-seal-reconnect: correct-guess echo present (game:guess correct)',
      entries.some((e) => e.name === 'game:guess' && e.payload?.correct === true)
    )
    check(
      'fixture async-seal-reconnect: seat swap present (turn:start round 2, role=drawer WITH word)',
      entries.some((e) => e.name === 'turn:start' && e.payload?.round === 2 && e.payload?.role === 'drawer' && typeof e.payload?.word === 'string')
    )
  }

  const failed = results.filter((r) => !r.ok)
  if (failed.length) {
    failNow(`run 1 FAILED (${failed.length}/${results.length} assertions): ${failed.map((f) => f.label).join(' | ')}`)
  }
  console.log('ASYNC-OK')
  await teardown(runBots)
  return { segCount, segBytes }
}

// RUN 2 — deadline expiry with the GUESSER absent (ROLE-ADAPTIVE): the guess
// timer started by the guesser's game:startRound expires while the guesser is
// offline -> the periodic store sweeper auto-resolves the round as timeout
// (sweepResolve, step 17): :rec truncated + online clients notified (the online
// DRAWER -> targeted turn:start round-2 copy, post-swap guesser role). Real-time
// waits are expected (endsAt ~30s out + the 60s sweeper interval).
async function runTimeoutRound(io) {
  console.log('\n=== RUN 2 — deadline expires with the guesser absent -> auto-resolve as timeout ===')
  await spawnServer('run2')
  const { word, runBots, drawerBot, guesserBot } = await pairAndStart(io, 'run2')
  const guesserName = guesserBot.name // 'A' or 'B' — the reconnecting identity
  const guesserUsername = guesserBot.username

  // Same role-adapted flow as run 1 through the guesser's startRound: the
  // guesser goes offline on the explicit-async entry (non-destructive
  // disconnect), all strokes recorded under <code>:rec, then the seal.
  guesserBot.socket.close()
  await drawStrokes(drawerBot, 11)
  drawerBot.socket.emit('game:submit') // seal -> subPhase 'guessing', endsAt null

  const G2 = await connectBot(io, guesserName, guesserUsername)
  runBots.push(G2)
  G2.socket.emit('player:identify', { deviceId: deviceIdFor(guesserName) })
  G2.socket.emit('profile:set', { username: guesserUsername, countryCode: COUNTRY_CODE })
  const snap = (await waitFor(G2, 'room:snapshot', null, STEP_TIMEOUT_MS, 'run2 G2 room:snapshot')).payload ?? {}
  check(
    'run2: snapshot = sealed guessing state with recorded segments',
    snap.phase === 'guessing' &&
      snap.deadline === null &&
      snap.role === 'guesser' &&
      snap.round === 1 &&
      Array.isArray(snap.segments) &&
      snap.segments.length >= 1,
    JSON.stringify(snap)?.slice(0, 200)
  )
  check(
    'run2: guesser snapshot carries NO word',
    !('word' in snap) && !JSON.stringify(snap).includes(String(word))
  )
  const segBytes2 = Buffer.byteLength(JSON.stringify(snap.segments ?? []), 'utf8')
  console.log(
    `[BYTES] run2 round-1 recording (pre-timeout): ${snap.segments?.length ?? 0} strokes, ` +
      `${segBytes2} bytes — sweepResolve truncates :rec to 0 at the timeout resolution (D-2)`
  )

  G2.socket.emit('game:startRound')
  const ru = (await waitFor(G2, 'room:updated', null, STEP_TIMEOUT_MS, 'run2 room:updated startRound')).payload ?? {}
  check(
    `run2: startRound -> room:updated guessStarted=true + endsAt ~ now+${TIMER_SECONDS}s`,
    ru.guessStarted === true &&
      typeof ru.endsAt === 'number' &&
      ru.endsAt > Date.now() + 20_000 &&
      ru.endsAt <= Date.now() + (TIMER_SECONDS + 3) * 1000,
    JSON.stringify(ru)?.slice(0, 200)
  )

  // The GUESSER goes ABSENT mid-guess-window (the drawer stays online).
  // endsAt-null records never expire, so the startRound above is what arms the
  // timeout.
  G2.socket.close()
  console.log(
    `[WAIT] guesser absent; waiting for endsAt expiry + periodic sweep ` +
      `(budget ${RESOLVE_TIMEOUT_MS}ms; real-time wait expected)`
  )
  const res = await waitFor(
    drawerBot,
    ['turn:start', 'game:end'],
    (p, ev) => ev === 'game:end' || p?.round === 2,
    RESOLVE_TIMEOUT_MS,
    'run2 sweep resolution (drawer)'
  )
  check(
    'run2: the online drawer receives the timeout resolution notify',
    res.event === 'turn:start' || res.event === 'game:end',
    res.event
  )
  if (res.event === 'turn:start') {
    check(
      'run2: resolution = turn:start round 2; the round-1 drawer is now the GUESSER, NO word',
      res.payload?.round === 2 &&
        res.payload?.role === 'guesser' &&
        !('word' in res.payload) &&
        !JSON.stringify(res.payload).includes(String(word)),
      JSON.stringify(res.payload)?.slice(0, 200)
    )
  } else {
    check(
      'run2: resolution = game:end {score, round, turns} (game ended early)',
      Number.isInteger(res.payload?.round) && Array.isArray(res.payload?.score),
      JSON.stringify(res.payload)?.slice(0, 200)
    )
  }

  // Step 15f (out-of-plan, user-approved): the sweep resolution (guessing-phase
  // timeout) broadcasts the ASYNC-only `round:end` {reason:'timeout', word}
  // note to BOTH players BEFORE the resolution notify. The guesser is ABSENT
  // here, so the proof is the online drawer's arrival-ordered log: exactly one
  // round:end (this run's single resolution), carrying the ENDED round's word,
  // and it precedes the resolution event (turn:start round 2 / game:end).
  const reIdx2 = drawerBot.log.findIndex((e) => e.event === 'round:end')
  const reP2 = reIdx2 >= 0 ? drawerBot.log[reIdx2].payload : null
  check(
    'run2: sweep resolution broadcasts round-end {reason:timeout, word} to the online drawer',
    !!reP2 && reP2.reason === 'timeout' && reP2.word === String(word),
    JSON.stringify(reP2)?.slice(0, 200)
  )
  check(
    'run2: round-end arrives BEFORE the resolution notify (drawer log order)',
    reIdx2 >= 0 && drawerBot.log.indexOf(res) > reIdx2,
    `roundEnd@${reIdx2} res@${drawerBot.log.indexOf(res)}`
  )

  // The absent bot reconnects -> the snapshot must show the ADVANCED state
  // (round advanced, fresh drawing phase) with :rec truncated (segments empty).
  // The expectations follow the ACTUAL post-swap seat: the reconnecting bot was
  // the round-1 GUESSER (the absent side), and the round-2 seat swap (rules.js
  // advance: drawer: 1 - state.drawer) makes it the round-2 DRAWER — so the
  // snapshot carries role=drawer + the word. (A post-swap GUESSER would instead
  // show NO word + D-4 waiting — endsAt null until startRound; that branch is
  // unreachable in this flow, the guesser always reconnects into the swapped
  // drawer seat. Drawer discipline: secrecy is proven at the online drawer's
  // guesser seam above, not here.)
  const G3 = await connectBot(io, guesserName, guesserUsername)
  runBots.push(G3)
  G3.socket.emit('player:identify', { deviceId: deviceIdFor(guesserName) })
  G3.socket.emit('profile:set', { username: guesserUsername, countryCode: COUNTRY_CODE })
  const snap2 = (await waitFor(G3, 'room:snapshot', null, STEP_TIMEOUT_MS, 'run2 G3 snapshot')).payload ?? {}
  check(
    'run2: reconnect snapshot shows the ADVANCED state (round 2, drawing, drawer)',
    snap2.round === 2 && snap2.phase === 'drawing' && snap2.role === 'drawer',
    JSON.stringify(snap2)?.slice(0, 200)
  )
  check(
    'run2: sweepResolve truncated :rec -> segments empty',
    Array.isArray(snap2.segments) && snap2.segments.length === 0,
    `segments=${snap2.segments?.length}`
  )
  // Drawer discipline: the round-2 drawer snapshot carries the word (guesser
  // secrecy is proven at the online drawer's guesser seam above, not here — the
  // reconnecting bot is the post-swap drawer, G3). Mirrors run1's resolution
  // check (typeof word === string).
  check(
    'run2: drawer snapshot (advanced state) carries the word',
    typeof snap2.word === 'string',
    `word type=${typeof snap2.word}`
  )

  // DUMP_FIXTURES=1 (doc 04 §5.2): async-timeout fixture. Source = the ONLINE
  // drawer (drawerBot) — the only client present when the guess deadline
  // expires, so its arrival-ordered log carries the TIMEOUT SWEEP resolution
  // notify (turn:start round 2 / game:end) and the round:end {reason:timeout}
  // note BEFORE it (the step 15f ordering proof lives on this socket).
  if (process.env.DUMP_FIXTURES === '1') {
    const entries = await dumpFixture(drawerBot, 'async-timeout.json')
    const resolution = (e) => e.name === 'game:end' || (e.name === 'turn:start' && e.payload?.round === 2)
    const reIdx = entries.findIndex((e) => e.name === 'round:end' && e.payload?.reason === 'timeout')
    const resIdx = entries.findIndex(resolution)
    check(
      'fixture async-timeout: round-end timeout note present (reason=timeout, word)',
      reIdx >= 0 && entries[reIdx].payload?.word === String(word)
    )
    check(
      'fixture async-timeout: sweep resolution notify present (turn:start round 2 or game:end)',
      resIdx >= 0
    )
    check(
      'fixture async-timeout: round:end arrives BEFORE the resolution notify (arrival order)',
      reIdx >= 0 && resIdx > reIdx,
      `roundEnd@${reIdx} resolution@${resIdx}`
    )
  }

  const failed = results.filter((r) => !r.ok)
  if (failed.length) {
    failNow(`run 2 FAILED (${failed.length}/${results.length} assertions): ${failed.map((f) => f.label).join(' | ')}`)
  }
  console.log('ASYNC-TIMEOUT-OK')
  await teardown(runBots)
  return { segBytes: segBytes2 }
}

// RUN 3 — DRAWING-phase expiry AUTO-SEALS (step 15e, out-of-plan user-approved):
// the drawer draws but NEVER submits; the drawing deadline expires -> the
// periodic store sweeper AUTO-SEALS the recording (identical to game:submit):
// the guesser receives room:updated {phase:'guessing', segments} and NO
// seat-swap turn:start arrives; then the guesser starts the round (D-4) and
// guesses correctly — the EXISTING resolution path resolves the round (seat
// swap via rules.js advance). Real-time waits expected (endsAt ~30s out + the
// 60s sweeper interval budget). ROLE-ADAPTIVE seats — never hardcoded.
async function runAutoSealRound(io) {
  console.log('\n=== RUN 3 — drawing-phase expiry auto-seals (step 15e): guesser notified, NO seat swap, correct guess resolves ===')
  await spawnServer('run3')
  const { word, runBots, drawerBot, guesserBot } = await pairAndStart(io, 'run3')

  // Role-adapted (SMOKE SEAT RULE): the drawer bot draws and NEVER submits;
  // the guesser bot stays ONLINE through the drawing phase so the auto-seal
  // notify is observable in real time.
  await drawStrokes(drawerBot, 9)
  const turnStartCount = (bot) => bot.log.filter((e) => e.event === 'turn:start').length

  console.log(
    `[WAIT] no submit — waiting for the drawing deadline (~now+${TIMER_SECONDS}s) to expire ` +
      `+ the periodic sweep to AUTO-SEAL (budget ${AUTOSEAL_TIMEOUT_MS}ms; real-time wait expected)`
  )
  const seal = await waitFor(
    guesserBot,
    'room:updated',
    (p) => p?.phase === 'guessing' && Array.isArray(p.segments) && p.segments.length >= 1,
    AUTOSEAL_TIMEOUT_MS,
    'run3 auto-seal room:updated (guesser)'
  )
  check(
    'run3: drawing-phase expiry -> guesser receives room:updated {phase:guessing, segments>=1}',
    seal.payload?.phase === 'guessing' &&
      Array.isArray(seal.payload.segments) &&
      seal.payload.segments.length >= 1,
    JSON.stringify(seal.payload)?.slice(0, 200)
  )
  check(
    'run3: auto-seal payload = the submit-seal shape (guessStarted=false, endsAt null, score array, NO word)',
    seal.payload?.guessStarted === false &&
      seal.payload?.endsAt === null &&
      Array.isArray(seal.payload?.score) &&
      !('word' in seal.payload) &&
      !JSON.stringify(seal.payload).includes(String(word)),
    JSON.stringify(seal.payload)?.slice(0, 200)
  )
  check(
    'run3: NO seat swap — no turn:start beyond the round-1 pairing on either bot',
    turnStartCount(drawerBot) === 1 && turnStartCount(guesserBot) === 1,
    `drawer=${turnStartCount(drawerBot)} guesser=${turnStartCount(guesserBot)}`
  )
  check(
    'run3: the drawer receives NO room:updated (auto-seal mirrors submit: guesser-only notify)',
    !drawerBot.log.some((e) => e.event === 'room:updated'),
    `${drawerBot.log.filter((e) => e.event === 'room:updated').length} room:updated event(s)`
  )

  // The guesser starts the guess round (D-4 Start-round flow) and guesses
  // correctly — the EXISTING resolution path (game:submit is never involved).
  guesserBot.socket.emit('game:startRound')
  const ru = (await waitFor(guesserBot, 'room:updated', (p) => p?.guessStarted === true, STEP_TIMEOUT_MS, 'run3 startRound room:updated')).payload ?? {}
  check(
    `run3: startRound -> room:updated guessStarted=true + endsAt ~ now+${TIMER_SECONDS}s`,
    ru.guessStarted === true &&
      typeof ru.endsAt === 'number' &&
      ru.endsAt > Date.now() + 20_000 &&
      ru.endsAt <= Date.now() + (TIMER_SECONDS + 3) * 1000,
    JSON.stringify(ru)?.slice(0, 200)
  )

  guesserBot.socket.emit('game:guess', { text: word })
  const echo = (await waitFor(guesserBot, 'game:guess', (g) => g?.correct === true, STEP_TIMEOUT_MS, 'run3 correct-guess echo')).payload ?? {}
  check(
    'run3: correct-guess echo correct:true (word via script memory, out-of-band)',
    echo?.correct === true &&
      echo?.text === String(word).trim().toLowerCase().replace(/[^a-z]/g, ''),
    JSON.stringify(echo)?.slice(0, 200)
  )

  // Step 15f (out-of-plan, user-approved): the async resolution broadcasts the
  // ASYNC-only `round:end` {reason:'correct', word, guesserUsername} note to
  // BOTH players BEFORE the next turn:start copies (asserted via log ordering
  // below) — the round is over, both learn the RESULT + THE WORD.
  const reG = await waitFor(
    guesserBot,
    'round:end',
    (p) => p?.reason === 'correct' && p?.word === String(word),
    STEP_TIMEOUT_MS,
    'run3 round:end (guesser)'
  )
  check(
    'run3: round-end broadcast reaches the guesser bot — reason=correct + the word + the guesser username',
    reG.payload?.reason === 'correct' &&
      reG.payload?.word === String(word) &&
      reG.payload?.guesserUsername === guesserBot.username,
    JSON.stringify(reG.payload)?.slice(0, 200)
  )
  const reD = await waitFor(
    drawerBot,
    'round:end',
    (p) => p?.reason === 'correct' && p?.word === String(word),
    STEP_TIMEOUT_MS,
    'run3 round:end (drawer)'
  )
  check(
    'run3: round-end broadcast reaches the drawer bot too (BOTH players learn the word at resolution)',
    reD.payload?.reason === 'correct' && reD.payload?.word === String(word),
    JSON.stringify(reD.payload)?.slice(0, 200)
  )

  const resG = await waitFor(
    guesserBot,
    ['turn:start', 'game:end'],
    (p, ev) => ev === 'game:end' || p?.round === 2,
    STEP_TIMEOUT_MS,
    'run3 resolution (guesser)'
  )
  check(
    'run3: resolution via the EXISTING path — turn:start round 2; the round-1 guesser is the NEW drawer WITH the word (seat swap)',
    resG.event === 'turn:start' &&
      resG.payload?.role === 'drawer' &&
      typeof resG.payload?.word === 'string' &&
      resG.payload.round === 2,
    JSON.stringify(resG.payload)?.slice(0, 200)
  )
  const resD = await waitFor(
    drawerBot,
    ['turn:start', 'game:end'],
    (p, ev) => ev === 'game:end' || p?.round === 2,
    STEP_TIMEOUT_MS,
    'run3 resolution (drawer)'
  )
  check(
    'run3: the round-1 drawer receives the round-2 guesser copy (NO word)',
    resD.event === 'turn:start' &&
      resD.payload?.role === 'guesser' &&
      !('word' in resD.payload) &&
      !JSON.stringify(resD.payload).includes(String(word)),
    JSON.stringify(resD.payload)?.slice(0, 200)
  )

  // Step 15f ordering proof: the round-end event precedes the round-2
  // turn:start copies in each bot's arrival-ordered log (server emits
  // round:end BEFORE the resolution notify on both async resolution paths).
  const roundEndBeforeNextTurn = (bot) => {
    const re = bot.log.find((e) => e.event === 'round:end')
    const ts = bot.log.find((e) => e.event === 'turn:start' && e.payload?.round === 2)
    return !!re && !!ts && bot.log.indexOf(re) < bot.log.indexOf(ts)
  }
  check(
    'run3: round-end arrives BEFORE the round-2 turn:start (guesser bot)',
    roundEndBeforeNextTurn(guesserBot),
    guesserBot.log.map((e) => e.event).join(',')
  )
  check(
    'run3: round-end arrives BEFORE the round-2 turn:start (drawer bot)',
    roundEndBeforeNextTurn(drawerBot),
    drawerBot.log.map((e) => e.event).join(',')
  )

  // DUMP_FIXTURES=1 (doc 04 §5.2): async-autoseal fixture. Source = the ONLINE
  // guesser (guesserBot) — the only client notified of the DRAWING-phase
  // auto-seal (the drawer gets no room:updated). Its ordered log carries the
  // auto-seal (room:updated phase=guessing, guessStarted=false, segments>=1),
  // the startRound ack, the round:end {reason:correct} note, and the seat
  // swap (turn:start round 2).
  if (process.env.DUMP_FIXTURES === '1') {
    const entries = await dumpFixture(guesserBot, 'async-autoseal.json')
    check(
      'fixture async-autoseal: drawing-phase auto-seal present (room:updated guessing, guessStarted=false, segments>=1)',
      entries.some((e) => e.name === 'room:updated' && e.payload?.phase === 'guessing' && e.payload?.guessStarted === false && Array.isArray(e.payload?.segments) && e.payload.segments.length >= 1)
    )
    check(
      'fixture async-autoseal: startRound ack present (room:updated guessStarted=true)',
      entries.some((e) => e.name === 'room:updated' && e.payload?.guessStarted === true)
    )
    check(
      'fixture async-autoseal: round-end correct note present (reason=correct, word)',
      entries.some((e) => e.name === 'round:end' && e.payload?.reason === 'correct' && e.payload?.word === String(word))
    )
    check(
      'fixture async-autoseal: seat swap present (turn:start round 2, role=drawer)',
      entries.some((e) => e.name === 'turn:start' && e.payload?.round === 2 && e.payload?.role === 'drawer')
    )
  }

  const failed = results.filter((r) => !r.ok)
  if (failed.length) {
    failNow(`run 3 FAILED (${failed.length}/${results.length} assertions): ${failed.map((f) => f.label).join(' | ')}`)
  }
  console.log('ASYNC-AUTOSEAL-OK')
  await teardown(runBots)
  return { sealSegments: seal.payload.segments.length }
}

async function main() {
  overallTimer = setTimeout(
    () => failNow(`overall deadline (${OVERALL_DEADLINE_MS}ms) exceeded`),
    OVERALL_DEADLINE_MS
  )

  // Orphan guard: refuse to run if something already holds the port.
  if (await portInUse(PORT)) failNow(`port ${PORT} already in use — refusing to run`)

  // socket.io-client (already a dependency; dynamic import with default fallback).
  const mod = await import('socket.io-client')
  const io = mod.io ?? mod.default?.io
  if (typeof io !== 'function') throw new SmokeError('socket.io-client: no io export found')

  const t0 = Date.now()
  const r1 = await runGuessRound(io)
  const r2 = await runTimeoutRound(io)
  const r3 = await runAutoSealRound(io)

  clearTimeout(overallTimer)
  console.log(
    `\n[SUMMARY] run1 recorded ${r1.segCount} strokes / ${r1.segBytes} bytes; ` +
      `run2 pre-timeout recording ${r2.segBytes} bytes (truncated to 0 at resolution); ` +
      `run3 auto-sealed after drawing expiry (${r3.sealSegments} segments); ` +
      `elapsed ${Math.round((Date.now() - t0) / 100) / 10}s; ` +
      `${results.length} assertions, 0 failed`
  )
  console.log('ASYNC-SMOKE-COMPLETE')
  await finish()
  process.exit(0)
}

// Last-resort orphan guard: SIGKILL every server child no matter how we exit.
process.on('exit', () => {
  try {
    killChildHard()
  } catch {
    /* ignore */
  }
})
process.on('uncaughtException', (err) => failNow(`uncaught exception: ${err?.stack ?? err}`))
process.on('unhandledRejection', (err) => failNow(`unhandled rejection: ${err?.stack ?? err}`))

main().catch((err) => failNow(`smoke error: ${err?.stack ?? err}`))