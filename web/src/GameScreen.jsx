// web/src/GameScreen.jsx — PLAN-react-port step 9a (part 1a) + 9b.
// Store wiring + display elements: round / timer / role badge / chips /
// winner-marking / scores / feed markup. Step 10 appends interaction.
// Step 10b (part 2b): countdown TICK lifecycle (view-owned interval) +
// focusGuessInput port wiring. Step 16: pause/resume room lifecycle —
// `paused` read from the snapshot (core-owned flag, never re-derived);
// controls gate through the shipped derived flags; the countdown
// freeze/resume rides the step-10 prevDeadlineRef edge logic unchanged.
// Step 17: async interaction gates — action buttons render from the gate
// enum's derived flags (showStartRoundBtn/showSubmitBtn/showGiveup,
// state.js:127-131 per doc 04 §3.5:219-223) + the view-owned submit
// optimistic hide via the shipped `locallySealed` (actions.js:96,110-113;
// the core clears it on the next targeted turn:start/room:snapshot, so the
// hide is snapshot-derived, never latched). Guess gating rides the shipped
// guessInputEnabled/guessFormVisible; HANDOFF gotcha (step 11): after
// game:end role=null and guessInputEnabled STAYS TRUE per the §3.5 formula
// (`role!=='drawer'`) — the view re-derives gating from the snapshot on
// every render and NEVER latches the flag false.
// Step 18: async restore rendering — the renderSegments port handler
// consumes the (segments, ctx) contract (game-client.js:123-127): null →
// clear, array → clear+full replay, {mode:'incremental'} → draw without
// clearing (doc 05 §5 F1). DrawCanvas keeps the game.js clear+replay
// signature, so the incremental path accumulates segments in a view ref
// and re-replays the FULL recording in ONE replay (no clear between
// segments inside one replay — pixel-identical to no-clear drawing).
// Restore state (role/round/word/timer) renders from the snapshot alone;
// the seal→startRound stash/replay is CORE-owned (pendingReplaySegments
// is not snapshot-shipped; the ack replay arrives through this port
// exactly once — the view adds no second replay source).
// Step 20b: screenshot button — transcribes the legacy #screenshot-btn
// click handler (public/js/main.js:122-128): calls downloadScreenshot
// (web/src/screenshot.js, step 20) with {canvas, word, players}. Canvas
// comes from the DrawCanvas handle's getCanvas(); word/players read from
// the snapshot (never rebuilt); the legacy handler had no button disable
// or error handling, so none is added here (screenshot.js owns the
// download).
//
// Store wiring (A9): useSyncExternalStore over the core's own
// subscribe/getState. Handle shape per web/src/game-client.js:185-198 —
// the core instance lives at client.core (handle/getState/subscribe +
// the 8 guarded actions), so GameScreen takes the client handle as its
// `client` prop and wires the core directly. Client-only app: no server
// snapshot path, no getServerSnapshot. No event-listener registration in
// the view (A10) — the core owns inbound events; this view only reads
// state.
//
// Secrecy rule: the word renders ONLY when role === 'drawer'.
// Derived values are re-derived from the snapshot inline every render
// (research doc 04 §3.5) — never latched; no local state or memo hooks.
//
// F5 (post-cutover bug round, out-of-plan user-approved): the invented
// game-screen classes/ids are transcribed onto the LEGACY markup that
// app.css styles (public/index.html:63-112): header.game-hud + .hud-meta/.hud-players
// chips (span.player-chip > .player-name/.player-score, ui.js:23-58),
// div#round-banner > p#round-banner-text + #next-round-btn, .game-main >
// .canvas-wrap (DrawCanvas + .draw-controls screenshot) + aside.guess-side
// (#feed > p, #start-round-btn, #submit-drawing-btn, #guess-form >
// #guess-input, #giveup-btn). The section#screen-game shell + h1#game-title
// live in App.jsx (F5). Doc 09 (round-2 bug round, out-of-plan
// user-approved): #home-btn + #color-picker/#size-picker IMPLEMENTED —
// view-owned brush state (no persistence, Q1) + App-level onHome prop
// (Q3 disposeClient); legacy CSS hooks already live in the SPA.
// Timer bar: --timer-fraction + data-state on #timer (ui.js:76-89).

import { useEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import DrawCanvas from './DrawCanvas';
import { downloadScreenshot } from './screenshot.js';

export function GameScreen({ client, onHome }) {
  // A9: the core IS the store — subscribe/getState come straight off the
  // handle. Both references are stable per client (created once by
  // mount()), which useSyncExternalStore requires.
  const state = useSyncExternalStore(client.core.subscribe, client.getStableState);

  // Inline snapshot reads — recomputed EVERY render, never latched.
  // Field names per the step-9a spec (round / deadline / role / word).
  // `paused` is CORE-OWNED (reduce.js room:paused/game:resumed set it;
  // the snapshot ships it verbatim) — read here, NEVER re-derived in
  // the view (step 16).
  const { round, deadline, role, word, paused } = state;

  // Timer: pure snapshot read of deadline.endsAt vs now (doc 04:225 —
  // countdown is data, the view ticks). deadline (or endsAt) null →
  // render nothing. The ticking interval is step 10's job.
  const endsAt = deadline?.endsAt ?? null;
  const remainingSec =
    endsAt != null ? Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)) : null;
  const timerText = remainingSec != null ? `${remainingSec}s` : null;

  // Timer BAR presentation (F5 — transcribes ui.js setTimer, ui.js:76-89,
  // + game.js:194-201: the legacy fraction denominator is the turn start
  // time, which the snapshot ships as deadline.startedAt — game.js:80).
  // fraction = remaining / max(1, endsAt - startedAt), clamped 0..1;
  // data-state 'ok' (>0.5) | 'warn' (0.2-0.5] | 'danger' (<=0.2). No
  // deadline → neither attribute (legacy setTimer(null) clears both; the
  // unlimited "∞" text is legacy behavior this view never had — timerText
  // stays null, unchanged). View-only presentation: re-derived from the
  // same snapshot fields every render/tick; no game-logic change.
  const startedAt = deadline?.startedAt ?? null;
  const timerFraction =
    endsAt != null && startedAt != null
      ? Math.min(
          1,
          Math.max(0, (endsAt - Date.now()) / Math.max(1, endsAt - startedAt)),
        )
      : null;
  const timerState =
    timerFraction == null
      ? null
      : timerFraction > 0.5
        ? 'ok'
        : timerFraction > 0.2
          ? 'warn'
          : 'danger';

  // === step 10b (A) — countdown TICK lifecycle (transcribed from
  // public/js/game.js:191-206 startCountdown) ===
  // Countdown is DATA: the core owns `deadline`; the view owns the
  // interval. Rules (design doc 05 §4.3): NO persistent tick, NO
  // mount-start interval — the interval starts ONLY on the deadline
  // null→number edge, detected via prevDeadlineRef (same pattern as
  // prevTokensRef below: only the previous value is remembered for the
  // edge check — no latched display value). The tick body checks
  // remaining = endsAt - Date.now(); when remaining <= 0 it clears the
  // interval (game.js:202 semantics — the core then clears deadline on
  // its own events). Stops on turn:end / game:end / submit: those
  // surface here as deadline → null (the core cleared it) and the stop
  // branch tears the interval down. forceTick (useReducer counter — same
  // pattern as forceFeed) re-renders so the ALREADY-RENDERED timer text
  // (deadline-based, step 9a) re-reads Date.now() every tick; no change
  // to the timer-text render logic itself. Dep is the primitive endsAt,
  // so unrelated snapshot churn never disturbs a running interval.
  const countdownTimerRef = useRef(null);
  const prevDeadlineRef = useRef(null);
  const [, forceTick] = useReducer((n) => n + 1, 0);

  useEffect(() => {
    const prevEndsAt = prevDeadlineRef.current;
    prevDeadlineRef.current = endsAt;

    // Stop any running interval: deadline → null (turn:end / game:end /
    // submit — the core cleared it) or a re-run/unmount.
    if (countdownTimerRef.current != null) {
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }

    // Start ONLY on the null → number edge (game.js:191 startCountdown).
    if (prevEndsAt == null && endsAt != null) {
      const turnEndsAt = endsAt;
      const tick = () => {
        const remainingMs = turnEndsAt - Date.now();
        if (remainingMs <= 0) {
          // Expired (game.js:202): stop the interval; the core clears
          // deadline on its own events.
          if (countdownTimerRef.current != null) {
            clearInterval(countdownTimerRef.current);
            countdownTimerRef.current = null;
          }
          return;
        }
        forceTick();
      };
      tick();
      countdownTimerRef.current = setInterval(tick, 250);
    }

    return () => {
      if (countdownTimerRef.current != null) {
        clearInterval(countdownTimerRef.current);
        countdownTimerRef.current = null;
      }
    };
  }, [endsAt]);

  // === step 9b (part 1b) derived values — same inline-every-render rule ===
  // Chip/winner/score fields per the core snapshot contract: players
  // [{username, score}], winnerUsername, turnToken. The feed is NOT on the
  // snapshot — it lives on the client handle as a subscribeable buffer
  // (web/src/game-client.js:50-102), consumed below.
  const { players, winnerUsername, turnToken } = state;
  const playerList = Array.isArray(players) ? players : [];

  // Feed re-render trigger: subscribe to the client's feed buffer and bump
  // a reducer counter on every push; render client.feed.getLines() at render
  // time (single source of truth — no local copy of the lines). Not
  // useSyncExternalStore: getLines() returns a fresh array each call, so
  // Object.is would never stabilize. The buffer is core-owned; the view
  // never writes feed text.
  const [, forceFeed] = useReducer((n) => n + 1, 0);
  useEffect(() => client.feed.subscribe(() => forceFeed()), [client]);

  // Winner-marking lifecycle (transcribed from the legacy turn:end handler,
  // public/js/game.js:660-694, plus the turn:start clear): chips CLEAR when
  // turnToken changes (turn:start) and MARK from winnerUsername (turn:end);
  // the mark then persists within the turn (legacy setChipWinner latched
  // until the next turn:start). Change detection uses a ref — NOT state or
  // memo hooks, and no latched display value: only the previous snapshot's
  // tokens are remembered, to detect change.
  const prevTokensRef = useRef({ turnToken: null, winnerUsername: undefined });
  const turnTokenChanged = turnToken !== prevTokensRef.current.turnToken;
  const winnerChanged = winnerUsername !== prevTokensRef.current.winnerUsername;
  prevTokensRef.current = { turnToken, winnerUsername };
  // Mark for THIS render: a turnToken change clears the mark (turn:start)
  // unless the same snapshot also changed winnerUsername (turn:end); within
  // a turn the mark persists. Tie → winnerUsername null → no chip marked
  // (legacy: higher score wins; tie → no marking, game.js:688-692).
  const markedUsername =
    turnTokenChanged && !winnerChanged ? null : winnerUsername;

  // === step 10a (part 2a) — interaction-layer state + wiring ===
  // Guess input value: VIEW-OWNED state (display text only — NOT a derived
  // flag, so it never conflicts with the inline-re-derive rule).
  const [guessValue, setGuessValue] = useState('');

  // === doc 09 §1 — brush pickers (out-of-plan, user-approved) ===
  // View-owned state, same pattern as guessValue. NO persistence (Q1
  // decision: GameScreen-local useState; resets on remount). Defaults
  // mirror legacy index.html:86,88 / game.js:105-106.
  const [brushColor, setBrushColor] = useState('#111111');
  const [brushSize, setBrushSize] = useState(6);

  // Canvas imperative handle: DrawCanvas's useImperativeHandle exposes
  // renderSegments(segments); the core replays stored segments through it.
  const canvasRef = useRef(null);

  // === step 18 — renderSegments port dispatch (restore stash/replay +
  // incremental strokes) ===
  // The client's canvas seam (game-client.js:123-127) hands the registered
  // handler (segments, ctx): array = replay (clear + full replay), null =
  // clear, ctx={mode:'incremental'} = draw WITHOUT clearing (doc 05 §5 F1;
  // game:stroke dispatch at reduce.js:204). DrawCanvas's handle keeps the
  // game.js signature — renderSegments(segments) ALWAYS clears + replays —
  // so the incremental path is wired HERE: stroke segments accumulate in
  // incrementalSegmentsRef and the FULL recording is re-replayed through
  // DrawCanvas in ONE call (one clear, then every segment stroked
  // back-to-back — no clear between segments inside one replay; the
  // resulting bitmap is pixel-identical to drawing without clearing).
  // Core-side orchestration is consumed, never re-implemented: the seal →
  // startRound two-phase stash (pendingReplaySegments, state.js:58 — NOT
  // snapshot-shipped) replays through this port exactly once at ack
  // (reduce.js:309-311 clears the stash after replaying), and the
  // turn:start wipe (renderSegments(null), reduce.js:149) empties the
  // buffer so a superseded round's strokes never leak.
  const incrementalSegmentsRef = useRef([]);

  // Register the core's renderSegments handler against the mounted canvas
  // (game-client.js setRenderSegmentsHandler); unregister on cleanup.
  useEffect(() => {
    client.setRenderSegmentsHandler((segments, ctx) => {
      if (!Array.isArray(segments)) {
        // null (or non-array) → clear only; empty the incremental buffer
        // (turn:start wipe / room reset).
        incrementalSegmentsRef.current = [];
        canvasRef.current?.renderSegments(segments);
        return;
      }
      if (ctx?.mode === 'incremental') {
        // game:stroke (reduce.js:204): append, then re-replay the FULL
        // recording — DrawCanvas clears once and strokes every segment
        // back-to-back in one replay (F1: no per-segment clearing).
        incrementalSegmentsRef.current =
          incrementalSegmentsRef.current.concat(segments);
        canvasRef.current?.renderSegments(incrementalSegmentsRef.current);
        return;
      }
      // Full replay — room:snapshot restore (reduce.js:251), the
      // seal→startRound ack / post-start notify (reduce.js:308,310), or
      // the turn:resume recording restore (reduce.js:379). The array IS
      // the whole recording: replace the buffer, then clear + replay once.
      incrementalSegmentsRef.current = segments.slice();
      canvasRef.current?.renderSegments(segments);
    });
    return () => client.setRenderSegmentsHandler(null);
  }, [client]);

  // === step 10b (B) — focusGuessInput port ===
  // Ref to the guess <input> below. The core's focusGuessInput port
  // (game-client.js setFocusGuessHandler — the core optional-chains the
  // registered handler at game-client.js:98,120-122) decides WHEN to
  // focus (startRound optimistic focus, seal-resume); the view owns HOW
  // (inputRef.current?.focus()). This replaces the legacy guessInput.focus()
  // call sites (game.js:251, 463). Register on mount, unregister on
  // cleanup — same pattern as the renderSegments handler above.
  const inputRef = useRef(null);
  useEffect(() => {
    client.setFocusGuessHandler(() => inputRef.current?.focus());
    return () => client.setFocusGuessHandler(null);
  }, [client]);

  // Guess submit: preventDefault, then MIRROR the core's guard — phase
  // 'guessing' without guessStarted → the core would reject, so return
  // WITHOUT clearing (watchlist (f): old text must survive a guard failure).
  // Empty/whitespace-only → no send. sendGuess() returns undefined, so
  // passing the mirror check IS the pass signal → clear only after it.
  function handleGuessSubmit(e) {
    e.preventDefault();
    if (state.async?.phase === 'guessing' && !state.async.guessStarted) return;
    const normalized = guessValue.trim().toLowerCase();
    if (!normalized) return;
    client.core.sendGuess(guessValue);
    setGuessValue('');
  }

  // === step 20b — screenshot click handler (transcribed from
  // public/js/main.js:122-128) ===
  // Legacy shape: downloadScreenshot({ canvas: <canvas element>,
  // word: game.word ?? null, players: [...] }) — no await, no button
  // disable, no error handling (screenshot.js owns the download). React
  // wiring: canvas comes from the DrawCanvas handle's getCanvas(); word
  // and players are the snapshot values read above (never rebuilt, never
  // latched — the closure re-reads them every render).
  function handleScreenshot() {
    downloadScreenshot({
      canvas: canvasRef.current?.getCanvas() ?? null,
      word: word ?? null,
      players: playerList,
    });
  }

  // === step 16 — pause/resume room lifecycle (NO new code paths) ===
  // Pause (core room:paused, game.js:603-610): the reducer sets
  // paused=true and stops the countdown (turnEndsAt=null, game.js:605),
  // so deadline.endsAt goes number→null — the step-10 edge effect above
  // tears the interval down (frozen), and the shipped derived flags fold
  // !paused: guessInputEnabled false → guess input disabled (game.js:608)
  // and showGiveup false → giveup unavailable (game.js:609). Resume
  // (core game:resumed, game.js:618-658): paused=false + endsAt restored
  // from the payload → the SAME flags re-enable EXACTLY those controls,
  // role-aware for free (a resumed drawer's input stays disabled —
  // 15b/game.js:623), and the null→number edge restarts the interval
  // per the snapshot deadline (game.js:648-649). The paused state itself
  // renders through data-paused below; feed notes ("Paused — …" /
  // "Resumed — …") arrive via the core feed port and render through
  // client.feed.getLines() above — the view never pushes them (no
  // double-write).
  return (
    <div
      className="game-screen"
      data-testid="game-screen"
      data-paused={paused ? 'true' : 'false'}
    >
      {/* HUD — legacy header.game-hud (index.html:66-74; app.css:169-263):
             round chip, timer chip, role badge, then .hud-meta wrapping the
             player chips + #home-btn (index.html:70-73; doc 09 §2 — the
             button slots in AFTER the chips div, app.css:221-225
             margin-left:auto pushes it right). */}
      <header className="game-hud">
        {/* a. ROUND counter — span#round (index.html:67; app.css:179,189) */}
        <span id="round" aria-label="Round">
          Round {round}
        </span>

        {/* b. TIMER text — nothing rendered while deadline/endsAt is null.
               span#timer (index.html:68; app.css:180,194-213) + the
               countdown bar: --timer-fraction / data-state per F5,
               transcribing ui.js setTimer (ui.js:76-89). */}
        <span
          id="timer"
          aria-label="Turn timer"
          style={
            timerFraction != null
              ? { '--timer-fraction': String(timerFraction) }
              : undefined
          }
          data-state={timerState}
        >
          {timerText}
        </span>

        {/* c. ROLE badge — the word is DRAWER-ONLY (secrecy rule).
               span#role-badge (index.html:69; app.css:181,215-219) */}
        <span id="role-badge" aria-label="Your role">
          {role === 'drawer' ? word : null}
        </span>

        <div className="hud-meta">
          {/* d. PLAYER CHIPS — rendered from the snapshot's players (the
                 list is NEVER rebuilt). Score re-derived from the snapshot
                 every render (legacy wrote turn:end scores into each chip's
                 .player-score span, game.js:672-682; `?? 0` default matches
                 game.js:681). Winner marking per markedUsername above
                 (legacy setChipWinner toggles .winner, game.js:686-692).
                 Chip structure per ui.js setPlayer (ui.js:23-58):
                 span.player-chip > .player-name + .player-score. */}
          <div className="hud-players" id="hud-players">
            {playerList.map((p) => (
              <span
                key={p.username}
                data-username={p.username}
                className={
                  markedUsername === p.username
                    ? 'player-chip winner'
                    : 'player-chip'
                }
              >
                <span className="player-name">{p.username}</span>
                <span className="player-score">{p.score ?? 0}</span>
              </span>
            ))}
          </div>
          {/* e. HOME BUTTON — doc 09 §2 (out-of-plan, user-approved):
                 legacy index.html:71-72 (button AFTER the chips div;
                 app.css:221-225 margin-left:auto pushes it right).
                 onClick delegates to App's handleHome via the onHome prop
                 (A10 — the view never touches the wire; App owns it).
                 No aria-label, no disabled state, ever (spec §2.1). */}
          <button id="home-btn" type="button" onClick={onHome}>
            Home
          </button>
        </div>
      </header>

      {/* i. BANNER + NEXT-ROUND — legacy div#round-banner (index.html:76-79;
             app.css:266-288: fixed overlay card with a p + the next-round
             button INSIDE). Moved here — between the HUD and .game-main —
             to match the legacy DOM order. The banner `kind` drives the
             next-round button from snapshot fields ONLY: kind==='round'
             (reduce.js:458) → button visible; kind==='final' (the game-end
             banner, reduce.js:440 — game:end does NOT clear it, it stays
             until Home) → button hidden. Visibility UNCHANGED from the old
             sibling render: banner && kind==='round' (banner null → kind
             undefined → no button). disabled + 'Waiting…' while
             nextRoundVotePending (actions.js:156-157; re-derived every
             render, never latched). */}
      {state.banner ? (
        <div id="round-banner" role="alert" aria-live="polite">
          <p id="round-banner-text">{state.banner.text}</p>
          {state.banner.kind === 'round' ? (
            <button
              id="next-round-btn"
              type="button"
              disabled={state.nextRoundVotePending}
              onClick={() => client.core.voteNextRound()}
            >
              {state.nextRoundVotePending ? 'Waiting…' : 'Next round'}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* === SEAM step 10 — interaction (FILLED in 10a: canvas wiring,
             guess form, action buttons, banner + next-round) === */}

      {/* f. GAME MAIN — legacy div.game-main grid (index.html:81;
             app.css:291-296): canvas column + aside.guess-side column. */}
      <div className="game-main">
        <div className="canvas-wrap">
          {/* g. DRAW CANVAS — imperative mount; canDraw mirrors the game.js:112
                 role guard (the core ALSO guards legality). Outbound segments
                 {x,y,last,color,size} pass straight into the guarded core
                 actions; inbound replay arrives via the renderSegments handler
                 registered above. */}
          <DrawCanvas
            ref={canvasRef}
            canDraw={role === 'drawer'}
            color={brushColor}
            size={brushSize}
            onStrokeStart={(seg) => client.core.beginStroke(seg)}
            onStrokeMove={(seg) => client.core.moveStroke(seg)}
            onStrokeEnd={() => client.core.endStroke()}
          />
          {/* .draw-controls (index.html:84-97; app.css:330-338) — the
              color/size pickers (index.html:85-88; doc 09 §1 — view-owned
              brushColor/brushSize state, NO persistence per Q1; the
              Number() coercion on size is MANDATORY: the server rejects
              non-finite size, handlers.js:1113,420) then the screenshot
              button in its LEGACY position (app.css:357-365:
              margin-left:auto pushes it right). Screenshot click:
              step 20b (transcribed from public/js/main.js:122-128): calls
              downloadScreenshot (web/src/screenshot.js, step 20) with
              {canvas, word, players}. Canvas comes from the DrawCanvas
              handle's getCanvas(); word/players read from the snapshot
              (never rebuilt); the legacy handler had no button disable or
              error handling, so none is added here (screenshot.js owns the
              download). */}
          <div className="draw-controls">
            {/* Color/size pickers — legacy DOM order (index.html:85-88),
                BEFORE #screenshot-btn. No disabled state, no aria-labels,
                no new CSS (app.css:342-355 hooks are already live). */}
            <label htmlFor="color-picker">Color</label>
            <input
              id="color-picker"
              type="color"
              value={brushColor}
              onChange={(e) => setBrushColor(e.target.value)}
            />
            <label htmlFor="size-picker">Size</label>
            <input
              id="size-picker"
              type="range"
              min="2"
              max="40"
              value={brushSize}
              onChange={(e) => setBrushSize(Number(e.target.value))}
            />
            <button
              id="screenshot-btn"
              type="button"
              aria-label="Screenshot"
              onClick={handleScreenshot}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none"
                   stroke="currentColor" strokeWidth="2" strokeLinecap="round"
                   strokeLinejoin="round" aria-hidden="true" focusable="false">
                <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path>
                <circle cx="12" cy="13" r="4"></circle>
              </svg>
            </button>
          </div>
        </div>

        <aside className="guess-side">
          {/* h. FEED — div#feed > p entries (index.html:101; app.css:374-391
                 — `#feed p` scopes the entry styling, so entries are <p>,
                 not <li>; legacy pushFeed creates one <p> per line,
                 ui.js:61-69). Rendered from client.feed.getLines() (the
                 buffer lives on the client handle, not the snapshot).
                 Core-owned text (no double-write): the view never
                 pushes/rewrites feed entries (game.js:665-671 — entries
                 arrive in the buffer already formatted). */}
          <div id="feed" aria-label="Game feed" aria-live="polite">
            {client.feed.getLines().map((entry, i) => (
              <p key={i}>{entry}</p>
            ))}
          </div>

          {/* Action buttons — step 17: async interaction gates from the
              gate enum, in legacy guess-side order (index.html:102-103:
              start-round + submit-drawing sit between the feed and the
              guess form). Visibility re-derived from the snapshot flags
              EVERY render (never latched); each flag is the core's pure
              derivation of (role, gate, endsAt, paused) — state.js:127-131
              per doc 04 §3.5:219-223:
                showStartRoundBtn = role==='guesser' &&
                                    gate==='sealed-not-started'
                showSubmitBtn     = role==='drawer' && gate==='drawing'
                showGiveup        = role==='drawer' && endsAt===null &&
                                    !paused
              Each onClick delegates to the guarded core action (the core
              re-guards and notifies the snapshot). */}
          {state.showStartRoundBtn ? (
            <button
              id="start-round-btn"
              type="button"
              onClick={() => client.core.startRound()}
            >
              Start round
            </button>
          ) : null}
          {/* Submit — showSubmitBtn (iff role==='drawer' &&
              gate==='drawing') AND NOT locallySealed: the view-owned
              optimistic hide (actions.js:96; old game.js:287 hid the button
              on click). submitDrawing sets locallySealed=true synchronously
              (actions.js:113) while asyncPhase stays 'drawing' (doc 04
              §3.4 item 2 — "my UI must look idle"), so the notify path
              (index.js:187) re-renders and the button hides immediately.
              The hide is snapshot-derived, never latched: the core clears
              locallySealed on the next targeted turn:start /
              room:snapshot (reduce.js:116,229). */}
          {state.showSubmitBtn && !state.locallySealed ? (
            <button
              id="submit-drawing-btn"
              type="button"
              onClick={() => client.core.submitDrawing()}
            >
              Submit
            </button>
          ) : null}
          {/* Guess form — form#guess-form + input#guess-input (index.html:104-108;
              app.css:393-409). Step 17: rendered only when the snapshot says
              guessFormVisible (= role!=='drawer', state.js:130); input
              gated by guessInputEnabled (= role!=='drawer' &&
              gate!=='sealed-not-started' && !paused, state.js:129) — both
              re-derived EVERY render, never latched. HANDOFF gotcha
              (step 11): after game:end role=null, so BOTH flags stay TRUE
              per the §3.5 formula — the view NEVER adds status-based
              latching/disabling here (game:end sets status 'game-over' +
              role=null; gating rides the shipped flags alone). Value is
              view-owned (guessValue above); submit mirrors the core guard
              before sending — see handleGuessSubmit. */}
          {state.guessFormVisible ? (
            <form id="guess-form" onSubmit={handleGuessSubmit}>
              <input
                ref={inputRef}
                id="guess-input"
                type="text"
                value={guessValue}
                onChange={(e) => setGuessValue(e.target.value)}
                disabled={!state.guessInputEnabled}
                autoComplete="off"
              />
              <button type="submit">Send</button>
            </form>
          ) : null}

          {/* Give up — button#giveup-btn (index.html:109; app.css:411-414).
              showGiveup re-derived from every snapshot (no core pending
              flag for giveup; the next server event corrects — doc 04 §3.4
              item 3; the click guard re-checks role/turnEndsAt). */}
          {state.showGiveup ? (
            <button
              id="giveup-btn"
              type="button"
              onClick={() => client.core.giveUp()}
            >
              Give up
            </button>
          ) : null}
        </aside>
      </div>
    </div>
  );
}