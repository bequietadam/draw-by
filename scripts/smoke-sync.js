// scripts/smoke-sync.js — PLAN-async-play step 13: sync fast-path preservation smoke.
//
// The async-play phase (steps 3-17) touched server code heavily, but sync play
// must stay behavior-identical. This self-contained smoke spawns server/index.js
// as its OWN child process (port 3000 hardcoded there; ROUND_ADVANCE_MS=200 via
// env so the round-end advance is fast), runs two socket.io-client bots through
// the full SYNC flow, and proves the async seams stayed gated:
//
//   - pairing succeeds (match:quick -> `paired` for both bots)
//   - game starts: turn:start carries the word for the drawer ONLY
//     (guesser copy has no `word` key and never contains the word string)
//   - drawer strokes via game:stroke relay as game:stroke to the guesser
//   - wrong guess relays `game:guess {correct:false}` (no state change);
//     a correct guess relays `correct:true` and scores the turn timer's
//     REMAINING seconds — proven per turn via `turn:end {points, score}`
//     (the sync GameRoom's final `game:end` is the minimal {turnsPlayed};
//     guesses land within ~1s of each turn:start, so points sit just under
//     TIMER_SECONDS)
//   - async-only events (room:snapshot, room:updated) NEVER fire, even when
//     player:identify is re-sent mid-game (fetch-on-connect gate stays shut)
//   - the game ends NATURALLY via game:end after all turns
//
// Prints SYNC-OK only when ALL assertions pass; exit 0 on success, non-zero +
// reason on failure. Hard overall deadline + per-step timeouts + exit-hook
// child kill: the script never hangs and never leaves an orphan server.
//
// Step-2 audit note (PLAN-async-play P6, 2027-01-01): this script is
// turn-count-agnostic by construction — NO hardcoded turn total ever existed
// in this file on this branch (the plan's "hardcoded 180-total" premise was
// stale). Expectations derive from the wire: totalTurns comes from the
// turn:start `turns` field; the per-turn and total scoring assertions derive
// from it + TIMER_SECONDS. Verified SYNC-OK under TURNS=10 (step 1, c703a0a)
// with strength intact (per-turn remaining-seconds points, word secrecy on
// both copies, total consistency). Comment-only change: ZERO assertion
// modifications.
//
// Usage: node scripts/smoke-sync.js

import { spawn } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HOST = '127.0.0.1'
const PORT = 3000 // server/index.js hardcodes this (locked, Cross-step notes)
const TIMER_SECONDS = 30 // timer:set value -> timed game; correct guess scores remaining seconds
const ROUND_ADVANCE_MS = '200' // handlers.js startGame env knob — fast round-end advance
const COUNTRY_CODE = 'AD' // a valid entry of shared/countries.js COUNTRIES (required by profile:set)
const OVERALL_DEADLINE_MS = 60_000 // hard guard: never hang
const STEP_TIMEOUT_MS = 15_000 // per-event wait
const SPAWN_WAIT_MS = 15_000 // server listen wait
const MAX_TURNS = 64 // loop safety cap (well above any plausible totalTurns)

const results = [] // {ok, label}
const asyncLeaks = [] // 'botName:event' entries — must stay empty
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

function failNow(reason) {
  console.error(`\nFAIL: ${reason}`)
  if (childOut) {
    console.error('--- server output (tail) ---')
    console.error(childOut.slice(-2000))
  }
  killChild()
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
  killChild()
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
// and optional predicate. Matched entries are marked consumed so each wire
// event is handled exactly once. Returns {event, payload}.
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
          `timeout waiting for ${wanted.join('|')} (${label || 'no label'}) on bot ${bot.name} after ${timeoutMs}ms; recent events: ${seen}`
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
  // NOTE: socket.io-client v4 captures ALL incoming events via the dedicated
  // onAny() mechanism — socket.on('any', ...) subscribes to a literal 'any'
  // event the server never emits (silently captures nothing).
  socket.onAny((event, ...args) => {
    bot.log.push({ event, payload: args[0], consumed: false })
    // Async-only events: any sighting is a preservation failure (checked at end).
    if (event === 'room:snapshot' || event === 'room:updated') {
      asyncLeaks.push(`${name}:${event}`)
    }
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

  // 3. socket.io-client (CJS-friendly; dynamic import with default fallback)
  const mod = await import('socket.io-client')
  const io = mod.io ?? mod.default?.io
  if (typeof io !== 'function') throw new SmokeError('socket.io-client: no io export found')

  const A = await connectBot(io, 'A', 'SmokeA')
  const B = await connectBot(io, 'B', 'SmokeB')

  // 4. identify + timer preference + profile.
  //    profile:set is REQUIRED before pairing (paired payload needs username+flag).
  //    player:identify also feeds the fetch-on-connect snapshot lookup — the gate
  //    that must stay shut for sync games (re-sent mid-game below as a probe).
  for (const bot of [A, B]) {
    bot.socket.emit('player:identify', { deviceId: `smoke-device-${bot.name}` })
    bot.socket.emit('timer:set', { seconds: TIMER_SECONDS })
    bot.socket.emit('profile:set', { username: bot.username, countryCode: COUNTRY_CODE })
  }
  await sleep(200)
  for (const bot of [A, B]) {
    const err = bot.log.find((e) => e.event === 'profile:error')
    if (err) failNow(`bot ${bot.name}: profile:error ${JSON.stringify(err.payload)} (bad profile?)`)
  }

  // 5. quick-match pairing (A queued first -> deterministic players[0] seat)
  A.socket.emit('match:quick')
  await sleep(150)
  B.socket.emit('match:quick')

  const pairedA = (await waitFor(A, 'paired', null, STEP_TIMEOUT_MS, 'paired')).payload
  const pairedB = (await waitFor(B, 'paired', null, STEP_TIMEOUT_MS, 'paired')).payload
  check(
    'pairing: A got `paired` (you=own id, opponent=SmokeB)',
    pairedA?.you?.id === A.socket.id &&
      pairedA?.you?.username === 'SmokeA' &&
      pairedA?.opponent?.username === 'SmokeB'
  )
  check(
    'pairing: B got `paired` (you=own id, opponent=SmokeA)',
    pairedB?.you?.id === B.socket.id && pairedB?.opponent?.username === 'SmokeA'
  )

  // Async-gate probe: re-send identify mid-game — fetch-on-connect must NOT
  // emit room:snapshot for a live sync game (asyncRooms gate stays shut).
  A.socket.emit('player:identify', { deviceId: 'smoke-device-A' })
  B.socket.emit('player:identify', { deviceId: 'smoke-device-B' })

  // 6. play turns until the natural end (`game:end`). The script plays BOTH
  //    seats: the word travels from the drawer's turn:start payload to the
  //    guesser's guess — wire secrecy itself is asserted on every turn below.
  let totalTurns = null
  let turnsPlayed = 0
  let word = null
  let ended = null
  let endedBot = null // which bot's log resolved the game:end (twin check below)
  let pointsSoFar = 0 // cumulative turn:end points across BOTH bots (scoring proof)
  const cumByUser = {} // per-bot cumulative points (roles alternate; each bot scores every other turn)
  while (turnsPlayed < MAX_TURNS) {
    const tsA = (await waitFor(A, 'turn:start', null, STEP_TIMEOUT_MS, 'turn:start A')).payload
    const tsB = (await waitFor(B, 'turn:start', null, STEP_TIMEOUT_MS, 'turn:start B')).payload
    turnsPlayed += 1
    const drawerBot = tsA?.role === 'drawer' ? A : B
    const guesserBot = drawerBot === A ? B : A
    const dTs = drawerBot === A ? tsA : tsB
    const gTs = drawerBot === A ? tsB : tsA

    check(
      `turn ${turnsPlayed}: drawer got role=drawer WITH the word`,
      typeof dTs?.word === 'string' && dTs.word.length > 0 && dTs.role === 'drawer',
      JSON.stringify(dTs)?.slice(0, 120)
    )
    check(
      `turn ${turnsPlayed}: guesser got role=guesser WITHOUT the word`,
      gTs?.role === 'guesser' &&
        !('word' in gTs) &&
        !JSON.stringify(gTs).includes(JSON.stringify(dTs?.word ?? '')),
      JSON.stringify(gTs)?.slice(0, 120)
    )
    if (totalTurns === null) {
      totalTurns = dTs?.turns
      if (!check('game meta: `turns` is a positive integer, consistent on both copies',
        Number.isInteger(totalTurns) && totalTurns >= 1 && gTs?.turns === totalTurns,
        `turns=${totalTurns}`)) {
        failNow('bad totalTurns — cannot proceed')
      }
    } else {
      check(
        `turn ${turnsPlayed}: consistent \`turns\` across copies`,
        dTs?.turns === totalTurns && gTs?.turns === totalTurns
      )
    }
    check(
      `turn ${turnsPlayed}: round matches play count`,
      dTs?.round === turnsPlayed,
      `round=${dTs?.round} expected=${turnsPlayed}`
    )
    const nowMs = Date.now()
    check(
      `turn ${turnsPlayed}: timed game (endsAt ~ now + ${TIMER_SECONDS}s)`,
      typeof dTs?.endsAt === 'number' &&
        dTs.endsAt > nowMs - 1000 &&
        dTs.endsAt <= nowMs + (TIMER_SECONDS + 2) * 1000,
      `endsAt=${dTs?.endsAt}`
    )

    word = dTs.word

    // 6a. first turn: stroke relay proof (game:stroke -> game:stroke)
    if (turnsPlayed === 1) {
      drawerBot.socket.emit('game:stroke', { x: 0.25, y: 0.75, last: null, color: '#123456', size: 4 })
      const s1 = await waitFor(
        guesserBot,
        'game:stroke',
        (s) =>
          s?.from === drawerBot.socket.id &&
          s?.x === 0.25 &&
          s?.y === 0.75 &&
          s?.color === '#123456' &&
          s?.size === 4 &&
          s?.last === null,
        STEP_TIMEOUT_MS,
        'stroke relay 1'
      )
      check('stroke relay: guesser received drawer stroke 1 (from=drawer, fields intact)', !!s1)
      drawerBot.socket.emit('game:stroke', {
        x: 0.5,
        y: 0.5,
        last: { x: 0.25, y: 0.75 },
        color: '#abcdef',
        size: 2,
      })
      const s2 = await waitFor(
        guesserBot,
        'game:stroke',
        (s) => s?.from === drawerBot.socket.id && s?.last?.x === 0.25 && s?.last?.y === 0.75 && s?.color === '#abcdef',
        STEP_TIMEOUT_MS,
        'stroke relay 2'
      )
      check('stroke relay: guesser received stroke carrying last-point', !!s2)
      const echo = await waitFor(
        drawerBot,
        'game:stroke',
        (s) => s?.from === drawerBot.socket.id && s?.x === 0.25,
        STEP_TIMEOUT_MS,
        'stroke echo'
      )
      check('stroke relay: drawer also receives its own stroke broadcast', !!echo)
    }

    // 6b. wrong guess relays correct:false (no state change) to BOTH players.
    //     Every broadcast copy is consumed here — stale copies from earlier
    //     turns would otherwise leak into later waits (roles alternate).
    guesserBot.socket.emit('game:guess', { text: 'xxwrongguessyy' })
    const wg = (
      await waitFor(guesserBot, 'game:guess', (g) => g?.correct === false, STEP_TIMEOUT_MS, 'wrong guess')
    ).payload
    check(
      'guess relay: wrong guess broadcast correct:false with guesser username',
      wg?.username === guesserBot.username && wg?.text === 'xxwrongguessyy',
      JSON.stringify(wg)
    )
    const dgWrong = (
      await waitFor(drawerBot, 'game:guess', (g) => g?.correct === false, STEP_TIMEOUT_MS, 'wrong guess (drawer view)')
    ).payload
    check(
      'guess relay: drawer also receives the wrong-guess broadcast',
      dgWrong?.username === guesserBot.username && dgWrong?.correct === false
    )

    // 6c. correct guess relays correct:true to BOTH players
    const expectedText = word.trim().toLowerCase().replace(/[^a-z]/g, '')
    guesserBot.socket.emit('game:guess', { text: word })
    const cg = (
      await waitFor(guesserBot, 'game:guess', (g) => g?.correct === true, STEP_TIMEOUT_MS, 'correct guess')
    ).payload
    check(
      'guess relay: correct guess broadcast correct:true + normalized text',
      cg?.text === expectedText,
      `expected=${expectedText} got=${JSON.stringify(cg)}`
    )
    const dg = (
      await waitFor(drawerBot, 'game:guess', (g) => g?.correct === true, STEP_TIMEOUT_MS, 'correct guess (drawer view)')
    ).payload
    check(
      'guess relay: drawer receives the correct-guess broadcast too',
      !!dg && dg.username === guesserBot.username
    )

    // 6d. turn resolution — `turn:end` carries the SCORING proof: `points`
    //     awarded this turn (the turn timer's remaining seconds) + cumulative
    //     per-player `score`. The async {score,round,turns} game:end shape is
    //     a different thing (handlers.js step 11a-i); sync game:end is
    //     minimal {turnsPlayed} — checked in section 7.
    //     Content predicate: only THIS turn's turn:end matches (nextRound is
    //     turnsPlayed+1; the final turn also carries final:true). Stale
    //     turn:end copies from earlier turns — the broadcast twins that race
    //     between the two sockets — can never match, no matter arrival order.
    const teOrEnd = await waitFor(
      guesserBot,
      ['game:end', 'turn:end'],
      (p, ev) => ev === 'game:end' || p?.nextRound === turnsPlayed + 1 || p?.final === true,
      STEP_TIMEOUT_MS,
      'turn:end-or-game:end'
    )
    if (teOrEnd.event === 'game:end') {
      ended = teOrEnd.payload
      endedBot = guesserBot
      break
    }
    const p = teOrEnd.payload
    check(
      `turn ${turnsPlayed}: turn:end reason=correct + guesser identified`,
      p?.reason === 'correct' &&
        p?.guesserCorrect === true &&
        p?.guesserUsername === guesserBot.username &&
        typeof p?.final === 'boolean',
      JSON.stringify(p)?.slice(0, 200)
    )
    check(
      `turn ${turnsPlayed}: scored remaining seconds — points=${p?.points} in [${TIMER_SECONDS - 6}, ${TIMER_SECONDS}]`,
      Number.isFinite(p?.points) && p.points >= TIMER_SECONDS - 6 && p.points <= TIMER_SECONDS,
      JSON.stringify(p)?.slice(0, 200)
    )
    const scoreRows = Array.isArray(p?.score) ? p.score : []
    const gCum = scoreRows.find((s) => s?.username === guesserBot.username)?.points
    const awarded = typeof p?.points === 'number' ? p.points : 0
    cumByUser[guesserBot.username] = (cumByUser[guesserBot.username] ?? 0) + awarded
    check(
      `turn ${turnsPlayed}: cumulative score for ${guesserBot.username} tracks awarded points (${gCum} === ${cumByUser[guesserBot.username]})`,
      Number.isInteger(gCum) && gCum === cumByUser[guesserBot.username],
      JSON.stringify(p?.score)
    )
    pointsSoFar += awarded

    // 6e. final turn -> the natural `game:end`; otherwise loop on to the
    //     next turn:start.
    if (turnsPlayed >= totalTurns) {
      const fin = await waitFor(guesserBot, 'game:end', null, STEP_TIMEOUT_MS, 'final game:end')
      ended = fin.payload
      endedBot = guesserBot
      break
    }
  }
  if (!ended) failNow(`never saw game:end after ${turnsPlayed} turns (totalTurns=${totalTurns})`)
  check('natural end: game:end arrived after all turns', turnsPlayed === totalTurns, `played=${turnsPlayed} turns=${totalTurns}`)

  // Wire vocabulary diagnostic: first observed payload per event type — pins
  // assertions (esp. scoring) to the ACTUAL sync payloads.
  const seenEvents = new Set()
  for (const e of [...A.log, ...B.log]) {
    if (seenEvents.has(e.event)) continue
    seenEvents.add(e.event)
    console.log(`[WIRE] ${e.event} -> ${JSON.stringify(e.payload)?.slice(0, 300)}`)
  }

  // 7. natural-end payload + the total scoring proof. The SYNC game:end is
  //    minimal {turnsPlayed} (observed wire shape); per-turn points (the
  //    remaining seconds) were asserted in the loop — the total must sit in
  //    [(TIMER-6)*N, TIMER*N], which fails on fixed-point scoring (e.g.
  //    10/turn), zero scoring, or doubled scoring.
  check(
    'game:end payload (sync shape): {turnsPlayed} === total turns',
    Number.isInteger(ended?.turnsPlayed) && ended.turnsPlayed === totalTurns,
    JSON.stringify(ended)
  )
  check(
    `scoring total: ${pointsSoFar} points over ${totalTurns} turns in [${(TIMER_SECONDS - 6) * totalTurns}, ${TIMER_SECONDS * totalTurns}] (remaining-seconds scoring)`,
    pointsSoFar >= (TIMER_SECONDS - 6) * totalTurns && pointsSoFar <= TIMER_SECONDS * totalTurns,
    `pointsSoFar=${pointsSoFar}`
  )
  // game:end is a broadcast — the twin bot's copy must have arrived too.
  const twinBot = endedBot === A ? B : A
  const endedTwin = (await waitFor(twinBot, 'game:end', null, STEP_TIMEOUT_MS, 'game:end twin')).payload
  check(
    'natural end: game:end broadcast to BOTH bots',
    endedTwin != null && typeof endedTwin === 'object',
    JSON.stringify(endedTwin)
  )

  // 8. the preservation proof: async-only events NEVER fired for sync bots
  await sleep(300) // grace: let any stray async event land
  check(
    'async gate: room:snapshot / room:updated NEVER fired for sync bots',
    asyncLeaks.length === 0,
    asyncLeaks.join(', ')
  )
  check(
    'sync hygiene: no timer:error / profile:error during the run',
    ![...A.log, ...B.log].some((e) => e.event === 'timer:error' || e.event === 'profile:error')
  )

  clearTimeout(overallTimer)
  const failed = results.filter((r) => !r.ok)
  if (failed.length) {
    console.error(`\n${failed.length} assertion(s) FAILED`)
    for (const f of failed) console.error(`  - ${f.label}`)
    await finish()
    process.exit(1)
  }
  console.log('\nSYNC-OK')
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