// web/src/DrawCanvas.jsx — canvas mechanics port (PLAN-react-port step 6).
//
// Transcribe-first port of the ~30 lines of canvas code at public/js/game.js
// (doc 04 §4:244 — "move wholesale into the view component with no logic
// change"): pointer handlers + coordinate mapping (game.js:94-136), context
// setup (game.js:70-73), renderStroke (game.js:139-153), replaySegments
// clear+loop (game.js:160-167).
//
// IMPERATIVE BITMAP (doc 03 §2:41): React state NEVER drives the bitmap.
// All mutable drawing data (ctx, drawing flag, last point) lives in refs;
// the canvas element is never re-rendered on stroke updates. The component
// has zero useState calls.
//
// PROP API (view-side, doc 04 §4:232-234):
//   - color/size props REPLACE currentBrush()'s pickers (game.js:103-108) —
//     the view owns the pickers and passes brush values in; defaults mirror
//     the old picker fallbacks (game.js:105-106).
//   - canDraw prop gates the pointer handlers (game.js:112/123 role guard;
//     the core ALSO guards legality — doc 04 §4:234 — so this is a view-side
//     convenience defaulting to true).
//   - onStrokeStart/onStrokeMove/onStrokeEnd are the outbound seam; stroke
//     emission to the core is a LATER step's wiring (GameScreen/App). The
//     callbacks receive the exact game:stroke segment payload
//     {x, y, last, color, size} (game.js:119, 127).
//
// IMPERATIVE HANDLE (doc 04 §2.3 renderSegments seam; later step registers
// via client.setRenderSegmentsHandler): ref.renderSegments(segments) —
// null → clear only, array → clear + full replay (game.js:160-167; the
// Array.isArray guard makes null fall through to clear-only for free).
// The (segments, ctx) incremental-mode parameter documented at
// web/src/game-client.js:123-124 is deferred to the wiring step — this port
// keeps replaySegments' game.js signature exactly.

import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';

// Coordinate space 800×600 (game.js:53-54; index.html:83 canvas attrs).
const CANVAS_W = 800;
const CANVAS_H = 600;

/**
 * The drawing canvas. Renders an 800×600 <canvas> and owns ALL canvas
 * mechanics imperatively; no prop change ever redraws the bitmap.
 *
 * @param {object} props
 * @param {string} [props.color='#111111'] brush color (view picker value)
 * @param {number} [props.size=6]          brush size  (view picker value)
 * @param {boolean} [props.canDraw=true]   view-side drawing gate
 * @param {(seg: {x: number, y: number, last: null, color: string, size: number}) => void} [props.onStrokeStart]
 * @param {(seg: {x: number, y: number, last: {x: number, y: number} | null, color: string, size: number}) => void} [props.onStrokeMove]
 * @param {() => void} [props.onStrokeEnd]
 * @param {{renderSegments: (segments: object[] | null) => void, getCanvas: () => HTMLCanvasElement | null}} ref
 */
const DrawCanvas = forwardRef(function DrawCanvas(
  { color = '#111111', size = 6, canDraw = true, onStrokeStart, onStrokeMove, onStrokeEnd },
  ref,
) {
  const canvasRef = useRef(null);
  const ctxRef = useRef(null);
  const drawingRef = useRef(false);   // game.js:76 `drawing`
  const lastPointRef = useRef(null);  // game.js:77 `lastPoint`

  // --- context setup (game.js:69-73) --------------------------------------
  useEffect(() => {
    const canvasEl = canvasRef.current;
    if (!canvasEl) return;
    const ctx = canvasEl.getContext('2d');
    if (ctx) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
    }
    ctxRef.current = ctx;
  }, []);

  // --- coordinate mapping: CSS-scaled canvas → 800×600 space (game.js:95-101)
  function toCanvasCoords(e) {
    const rect = canvasRef.current.getBoundingClientRect();
    return {
      x: Math.round(((e.clientX - rect.left) / rect.width) * CANVAS_W),
      y: Math.round(((e.clientY - rect.top) / rect.height) * CANVAS_H),
    };
  }

  // --- inbound stroke rendering (game.js:139-153) — NO logic change -------
  function renderStroke({ x, y, last, color: segColor, size: segSize }) {
    const ctx = ctxRef.current;
    if (!ctx) return;
    ctx.strokeStyle = segColor;
    ctx.lineWidth = segSize;
    ctx.beginPath();
    if (last) {
      ctx.moveTo(last.x, last.y);
      ctx.lineTo(x, y);
    } else {
      // single tap → dot
      ctx.moveTo(x, y);
      ctx.lineTo(x + 0.01, y);
    }
    ctx.stroke();
  }

  // --- async replay (game.js:160-167) — clear + full loop, NO logic change.
  // Stored segments are {x, y, last, color, size} — shape-compatible with
  // the live game:stroke payload, so replay is pixel-identical. null (or any
  // non-array) clears and loops over nothing.
  function replaySegments(segments) {
    const ctx = ctxRef.current;
    const canvasEl = canvasRef.current;
    if (!ctx || !canvasEl) return;
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    for (const seg of Array.isArray(segments) ? segments : []) {
      if (!seg || typeof seg.x !== 'number' || typeof seg.y !== 'number') continue;
      renderStroke(seg);
    }
  }

  // Imperative render target for the client's renderSegments port: the
  // parent registers this via client.setRenderSegmentsHandler in a later
  // step (web/src/game-client.js:194-196). Also exposes getCanvas() (step
  // 20b) — the live <canvas> DOM element for consumers that need it
  // directly (e.g. GameScreen's screenshot wiring); no other behavior.
  useImperativeHandle(ref, () => ({
    renderSegments(segments) {
      replaySegments(segments);
    },
    getCanvas: () => canvasRef.current,
  }), []);

  // --- outbound drawing (incremental stroke segments; game.js:111-136) ----
  // The segment payload is handed to the parent's callbacks unchanged; the
  // core/wiring step decides how (or whether) it is emitted.
  function handlePointerDown(e) {
    if (!canDraw) return; // game.js:112 `if (role !== 'drawer') return;`
    e.preventDefault();
    canvasRef.current.setPointerCapture?.(e.pointerId);
    drawingRef.current = true;
    const { x, y } = toCanvasCoords(e);
    lastPointRef.current = { x, y };
    onStrokeStart?.({ x, y, last: null, color, size });
  }

  function handlePointerMove(e) {
    if (!drawingRef.current || !canDraw) return; // game.js:123
    e.preventDefault();
    const { x, y } = toCanvasCoords(e);
    onStrokeMove?.({ x, y, last: lastPointRef.current, color, size });
    lastPointRef.current = { x, y };
  }

  // game.js:131-134 endStroke — no emit; onStrokeEnd is a pure notification.
  function endStroke() {
    drawingRef.current = false;
    lastPointRef.current = null;
    onStrokeEnd?.();
  }

  return (
    <canvas
      id="canvas"
      ref={canvasRef}
      width={CANVAS_W}
      height={CANVAS_H}
      aria-label="Drawing canvas"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endStroke}
      onPointerCancel={endStroke}
    />
  );
});

export default DrawCanvas;