// scripts/smoke-async.js — PLAN-async-play step 14: async Bundle-A loop smoke.
//
// Two runs against self-spawned server children (fresh child PER RUN, port 3000,
// ROUND_ADVANCE_MS=200 env), driven by socket.io-client bots:
//
//   RUN 1 (ASYNC-OK) — the Bundle A loop:
//     - A+B pair (A first -> deterministic players[0] seat); A is the round-1 drawer.
//     - A draws PRE-conversion strokes (sync relay; the step-9b tap records them
//       under <code>:rec — conversion PRESERVES recordings, verified in handlers.js).
//     - B.close() -> the live sync game CONVERTS to async (step 9b: state extracted,
//       :rec preserved, GameRoom silenced, asyncRooms-marked, endsAt = preserved
//       drawing deadline). No event goes to A; CONVERSION_SETTLE_MS covers the hop.
//     - A draws MORE strokes (recorded) -> A game:submit (no payload; async-only).
//       KNOWN RISK: if conversion had not landed, submit no-ops and B's reconnect
//       gets NO snapshot (fetch-on-connect gate stays shut for live sync games) —
//       the snapshot wait fails loudly instead of hanging.
//     - B reconnects (fresh socket, SAME deviceId) + identify/profile -> room:snapshot
//       (guesser copy: phase='guessing', deadline=null, segments>=1, NO word).
//     - B game:startRound (no payload) -> room:updated {guessStarted, endsAt ~+30s}.
//     - B game:guess {text: word} (word via script memory, out-of-band) -> correct
//       echo -> round resolves: phase still 'playing' (round 1 of N) -> targeted
//       turn:start copies (B = new drawer WITH word, A = guesser WITHOUT word).
//     - SCORE PROOF: the async wire carries no score at the turn:start seam, so B
//       reconnects once more (third connection) -> snapshot carries the resolved
//       record: exactly one score entry in [5, TIMER_SECONDS] + segments empty
//       (D-2 :rec truncate at resolution).
//
//   RUN 2 (ASYNC-TIMEOUT-OK) — deadline expiry auto-resolution:
//     - Fresh child; same flow through B game:startRound (endsAt = +30s).
//     - B.close() -> B ABSENT mid-guess-window (A stays online).
//     - endsAt passes -> the periodic store sweeper (index.js onSweep ->
//       sweepDeadlines -> handlers.sweepResolve, step 17) truncates :rec and
//       notifies online clients: A receives the targeted turn:start round-2 copy
//       (guesser, no word) — real-time wait, RESOLVE_TIMEOUT_MS budget.
//     - B reconnects -> snapshot shows the ADVANCED state (round 2, drawing) with
//       segments EMPTY (sweepResolve truncated :rec).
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
// Usage: node scripts/smoke-async.js

import { spawn } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HOST = '127.0.0.1'
const PORT = 3000 // server/index.js hardcodes this
const TIMER_SECONDS = 30 // timer:set value -> timed game; guess scores remaining seconds
const ROUND_ADVANCE_MS = '200' // handlers.js startGame env knob (sync path only; harmless here)
const COUNTRY_CODE = 'AD' // valid shared/countries.js entry (required by profile:set)
const OVERALL_DEADLINE_MS = 180_000 // hard guard: never hang (run1 ~12s + run2 ~40-60s)
const STEP_TIMEOUT_MS = 15_000 // per-event wait
const RESOLVE_TIMEOUT_MS = 80_000 // run 2: endsAt (30s) + periodic-sweeper interval budget
const SPAWN_WAIT_MS = 15_000 // server listen wait
const CONVERSION_SETTLE_MS = 600 // disconnect -> async conversion settle (handlers run sync server-side)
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

// A handful of light taps (~70ms spacing; rate-limiter friendly). Pre-conversion
// taps ride the sync relay AND the step-9b :rec tap; post-conversion taps are
// recorded by the async branch only (no relay). Same payload shape either way.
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

// Identify + timer preference + profile for both bots, quick-match pairing,
// round-1 turn:start assertions (A = drawer WITH word; B = guesser WITHOUT),
// returns the word via script memory (out-of-band — never on B's wire).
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
  A.socket.emit('match:quick')
  await sleep(150)
  B.socket.emit('match:quick')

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

  const tsA = (await waitFor(A, 'turn:start', null, STEP_TIMEOUT_MS, `${label} turn:start A`)).payload
  const word = tsA?.word
  check(
    `${label}: round 1 — A is the drawer WITH the word`,
    tsA?.role === 'drawer' && typeof word === 'string' && word.length > 0,
    JSON.stringify(tsA)?.slice(0, 140)
  )
  check(
    `${label}: round 1 — turns is a positive integer`,
    Number.isInteger(tsA?.turns) && tsA.turns >= 1,
    `turns=${tsA?.turns}`
  )
  const tsB = (await waitFor(B, 'turn:start', null, STEP_TIMEOUT_MS, `${label} turn:start B`)).payload
  check(
    `${label}: round 1 — B (guesser) has NO word`,
    tsB?.role === 'guesser' && !('word' in tsB) && !JSON.stringify(tsB).includes(String(word)),
    JSON.stringify(tsB)?.slice(0, 140)
  )
  return { A, B, word, runBots }
}

// RUN 1 — Bundle A loop: A draws while B is offline (strokes recorded), B
// reconnects -> room:snapshot, B guesses correctly -> round resolves with score.
async function runGuessRound(io) {
  console.log('\n=== RUN 1 — async guess round (B offline while A draws; reconnect + correct guess) ===')
  await spawnServer('run1')
  const { A, B, word, runBots } = await pairAndStart(io, 'run1')

  // Pre-conversion strokes: sync relay to B + recorded by the step-9b :rec tap.
  await drawStrokes(A, 3)

  // B goes offline -> the live sync game CONVERTS to async (9b). No wire event
  // goes to A; the conversion itself is synchronous in the server's disconnect
  // handler — the settle sleep only covers the client->server close hop.
  B.socket.close()
  await sleep(CONVERSION_SETTLE_MS)

  // Post-conversion strokes: recorded under <code>:rec (async drawer only).
  await drawStrokes(A, 10)

  // A submits early ("send it") — async-only, no payload. If conversion had not
  // landed this no-ops; B's reconnect then gets no snapshot and the wait fails
  // loudly (the segments/phase assertions below are the conversion proof).
  A.socket.emit('game:submit')

  // B reconnects: fresh socket, SAME deviceId -> identify/profile trigger the
  // fetch-on-connect snapshot for the async/converted game.
  const B2 = await connectBot(io, 'B', 'SmokeB')
  runBots.push(B2)
  B2.socket.emit('player:identify', { deviceId: deviceIdFor('B') })
  B2.socket.emit('profile:set', { username: 'SmokeB', countryCode: COUNTRY_CODE })

  const snap = (await waitFor(B2, 'room:snapshot', null, STEP_TIMEOUT_MS, 'run1 B2 room:snapshot')).payload ?? {}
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

  // B starts the guess round -> room:updated (guesser only) with guessStarted + endsAt.
  B2.socket.emit('game:startRound')
  const ru = (await waitFor(B2, 'room:updated', null, STEP_TIMEOUT_MS, 'run1 room:updated startRound')).payload ?? {}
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

  // B guesses correctly — word travels via script memory (out-of-band).
  B2.socket.emit('game:guess', { text: word })
  const echo = (await waitFor(B2, 'game:guess', (g) => g?.correct === true, STEP_TIMEOUT_MS, 'run1 correct-guess echo (B2)')).payload ?? {}
  check(
    'run1: correct-guess echo correct:true + normalized text + guesser username',
    echo.correct === true &&
      echo.username === 'SmokeB' &&
      echo.text === String(word).trim().toLowerCase().replace(/[^a-z]/g, ''),
    JSON.stringify(echo)?.slice(0, 200)
  )
  const echoA = (await waitFor(A, 'game:guess', (g) => g?.correct === true, STEP_TIMEOUT_MS, 'run1 correct-guess echo (A)')).payload
  check(
    'run1: drawer A also receives the correct-guess broadcast',
    echoA?.correct === true && echoA?.username === 'SmokeB'
  )

  // Round resolves — the game is NOT over (round 1 of N) -> targeted turn:start
  // copies (D-2 :rec truncated at resolution BEFORE the notify).
  const resB = await waitFor(
    B2,
    ['turn:start', 'game:end'],
    (p, ev) => ev === 'game:end' || p?.round === 2,
    STEP_TIMEOUT_MS,
    'run1 resolution (B2)'
  )
  check(
    'run1: resolution -> turn:start round 2; B = NEW drawer WITH the word',
    resB.event === 'turn:start' &&
      resB.payload?.role === 'drawer' &&
      typeof resB.payload?.word === 'string' &&
      resB.payload.round === 2,
    JSON.stringify(resB.payload)?.slice(0, 200)
  )
  const resA = await waitFor(
    A,
    ['turn:start', 'game:end'],
    (p, ev) => ev === 'game:end' || p?.round === 2,
    STEP_TIMEOUT_MS,
    'run1 resolution (A)'
  )
  check(
    'run1: A receives the guesser copy (round 2, NO word)',
    resA.event === 'turn:start' &&
      resA.payload?.role === 'guesser' &&
      !('word' in resA.payload) &&
      !JSON.stringify(resA.payload).includes(String(word)),
    JSON.stringify(resA.payload)?.slice(0, 200)
  )

  // SCORE PROOF: the async turn:start seam carries no score — reconnect B once
  // more (third connection) so the snapshot exposes the resolved record's score
  // (exactly one entry scored in [5, TIMER_SECONDS]; the other 0) and the D-2
  // truncation (segments empty after resolution).
  B2.socket.close()
  await sleep(300)
  const B3 = await connectBot(io, 'B', 'SmokeB')
  runBots.push(B3)
  B3.socket.emit('player:identify', { deviceId: deviceIdFor('B') })
  B3.socket.emit('profile:set', { username: 'SmokeB', countryCode: COUNTRY_CODE })
  const snap2 = (await waitFor(B3, 'room:snapshot', null, STEP_TIMEOUT_MS, 'run1 score-check snapshot')).payload ?? {}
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

  const failed = results.filter((r) => !r.ok)
  if (failed.length) {
    failNow(`run 1 FAILED (${failed.length}/${results.length} assertions): ${failed.map((f) => f.label).join(' | ')}`)
  }
  console.log('ASYNC-OK')
  await teardown(runBots)
  return { segCount, segBytes }
}

// RUN 2 — deadline expiry with B absent: the guess timer started by B's
// game:startRound expires while B is offline -> the periodic store sweeper
// auto-resolves the round as timeout (sweepResolve, step 17): :rec truncated +
// online clients notified (A online -> targeted turn:start round-2 copy).
// Real-time waits are expected (endsAt ~30s out + sweep interval).
async function runTimeoutRound(io) {
  console.log('\n=== RUN 2 — deadline expires with B absent -> auto-resolve as timeout ===')
  await spawnServer('run2')
  const { A, B, word, runBots } = await pairAndStart(io, 'run2')

  // Same flow as run 1 through B's startRound.
  await drawStrokes(A, 3) // pre-conversion (recorded by the 9b tap)
  B.socket.close() // conversion trigger
  await sleep(CONVERSION_SETTLE_MS)
  await drawStrokes(A, 8) // post-conversion (recorded under <code>:rec)
  A.socket.emit('game:submit') // seal -> subPhase 'guessing', endsAt null

  const B2 = await connectBot(io, 'B', 'SmokeB')
  runBots.push(B2)
  B2.socket.emit('player:identify', { deviceId: deviceIdFor('B') })
  B2.socket.emit('profile:set', { username: 'SmokeB', countryCode: COUNTRY_CODE })
  const snap = (await waitFor(B2, 'room:snapshot', null, STEP_TIMEOUT_MS, 'run2 B2 room:snapshot')).payload ?? {}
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

  B2.socket.emit('game:startRound')
  const ru = (await waitFor(B2, 'room:updated', null, STEP_TIMEOUT_MS, 'run2 room:updated startRound')).payload ?? {}
  check(
    `run2: startRound -> room:updated guessStarted=true + endsAt ~ now+${TIMER_SECONDS}s`,
    ru.guessStarted === true &&
      typeof ru.endsAt === 'number' &&
      ru.endsAt > Date.now() + 20_000 &&
      ru.endsAt <= Date.now() + (TIMER_SECONDS + 3) * 1000,
    JSON.stringify(ru)?.slice(0, 200)
  )

  // B goes ABSENT mid-guess-window (A stays online). endsAt-null records never
  // expire, so the startRound above is what arms the timeout.
  B2.socket.close()
  console.log(
    `[WAIT] B absent; waiting for endsAt expiry + periodic sweep ` +
      `(budget ${RESOLVE_TIMEOUT_MS}ms; real-time wait expected)`
  )
  const res = await waitFor(
    A,
    ['turn:start', 'game:end'],
    (p, ev) => ev === 'game:end' || p?.round === 2,
    RESOLVE_TIMEOUT_MS,
    'run2 sweep resolution (A)'
  )
  check(
    'run2: A (online) receives the timeout resolution notify',
    res.event === 'turn:start' || res.event === 'game:end',
    res.event
  )
  if (res.event === 'turn:start') {
    check(
      'run2: resolution = turn:start round 2, A = guesser, NO word',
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

  // B reconnects -> the snapshot must show the ADVANCED state (round advanced,
  // fresh drawing phase) with :rec truncated (segments empty). The resolution
  // swapped roles (A = round-2 guesser per the notify above), so B is the
  // round-2 DRAWER: the snapshot carries role=drawer and the word (drawer
  // discipline — guessers never do; secrecy is proven at the A-guesser seam).
  const B3 = await connectBot(io, 'B', 'SmokeB')
  runBots.push(B3)
  B3.socket.emit('player:identify', { deviceId: deviceIdFor('B') })
  B3.socket.emit('profile:set', { username: 'SmokeB', countryCode: COUNTRY_CODE })
  const snap2 = (await waitFor(B3, 'room:snapshot', null, STEP_TIMEOUT_MS, 'run2 B3 snapshot')).payload ?? {}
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
  // secrecy is proven at the A-guesser resolution seam above, not here — B3 is
  // the drawer now). Mirrors run1's resolution check (typeof word === string).
  check(
    'run2: drawer snapshot (advanced state) carries the word',
    typeof snap2.word === 'string',
    `word type=${typeof snap2.word}`
  )

  const failed = results.filter((r) => !r.ok)
  if (failed.length) {
    failNow(`run 2 FAILED (${failed.length}/${results.length} assertions): ${failed.map((f) => f.label).join(' | ')}`)
  }
  console.log('ASYNC-TIMEOUT-OK')
  await teardown(runBots)
  return { segBytes: segBytes2 }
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

  clearTimeout(overallTimer)
  console.log(
    `\n[SUMMARY] run1 recorded ${r1.segCount} strokes / ${r1.segBytes} bytes; ` +
      `run2 pre-timeout recording ${r2.segBytes} bytes (truncated to 0 at resolution); ` +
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