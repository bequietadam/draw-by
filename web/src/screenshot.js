// screenshot.js — client-side PNG export (PLAN-react-mvp step 20; verbatim port
// of public/js/screenshot.js — compositing unchanged; step 20b wires it into
// GameScreen's screenshot button).
// Composites the drawing canvas + word + both usernames/flags onto a padded
// offscreen canvas, then downloads it via toDataURL('image/png') and a
// temporary <a download>. Colors are read from the tokens.css custom
// properties at runtime (single source; hex values are fallbacks only).
//
// Flag rule (Cross-step contract): entries with flagUrl set draw the SVG via
// new Image() (loaded with Promise.all before compositing); otherwise the
// flag emoji renders as text. flagUrl values are root-absolute ('/flags/<slug>.svg')
// and are consumed verbatim; step 21 copies public/flags → web/public/flags.

const PAD = 24;          // outer padding
const HEADER_H = 130;    // word + player band
const FOOTER_H = 44;     // caption band
const BORDER_W = 3;      // matches --border-w

function token(name, fallback) {
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return value || fallback;
}

function loadFlag(flagUrl) {
  return new Promise((resolve) => {
    if (!flagUrl) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null); // a missing flag never blocks the export
    img.src = flagUrl;
  });
}

/**
 * Build + download the screenshot.
 * @param {{canvas: HTMLCanvasElement, word?: string, players: Array<{username?: string, flag?: string, flagUrl?: string}>}} opts
 */
export async function downloadScreenshot({ canvas, word, players = [] }) {
  if (!canvas) return;

  const bg = token('--c-bg', '#fdf6e7');
  const ink = token('--c-ink', '#1a1a1a');
  const surface = token('--c-surface', '#fffdf5');
  const accent = token('--c-yellow', '#ffd23f');
  const displayFont = token('--font-display', '"Comic Sans MS", cursive');

  // Pre-load any flagUrl images so compositing is synchronous afterwards.
  const flagImages = await Promise.all(players.map((p) => loadFlag(p?.flagUrl)));

  const out = document.createElement('canvas');
  out.width = canvas.width + PAD * 2;
  out.height = canvas.height + HEADER_H + FOOTER_H + PAD * 2;
  const ctx = out.getContext('2d');
  if (!ctx) return;

  // --- background + header ------------------------------------------------
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, out.width, out.height);

  ctx.fillStyle = ink;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `bold 52px ${displayFont}`;
  const wordText = word ? `"${word}"` : 'draw-by';
  ctx.fillText(wordText, out.width / 2, PAD + 44);

  // --- player band: left player, right player, flags per contract ----------
  const bandY = PAD + 96;
  ctx.font = `24px ${displayFont}`;
  players.forEach((p, i) => {
    const img = flagImages[i];
    const name = p?.username ?? 'player';
    const left = i === 0;
    const x = left ? PAD + 8 : out.width - PAD - 8;
    ctx.textAlign = left ? 'left' : 'right';
    ctx.fillStyle = ink;
    ctx.fillText(name, x, bandY);
    const nameW = ctx.measureText(name).width;
    if (img) {
      const fw = 36;
      const fh = 24;
      const fx = left ? x + nameW + 10 : x - nameW - 10 - fw;
      ctx.drawImage(img, fx, bandY - fh / 2, fw, fh);
    } else if (p?.flag) {
      ctx.fillText(p.flag, left ? x + nameW + 10 : x - nameW - 10, bandY);
    }
  });

  // --- drawing area: surface card with hard border --------------------------
  const areaY = PAD + HEADER_H;
  ctx.fillStyle = surface;
  ctx.fillRect(PAD, areaY, canvas.width, canvas.height);
  ctx.drawImage(canvas, PAD, areaY);
  ctx.strokeStyle = ink;
  ctx.lineWidth = BORDER_W;
  ctx.strokeRect(
    PAD - BORDER_W / 2,
    areaY - BORDER_W / 2,
    canvas.width + BORDER_W,
    canvas.height + BORDER_W
  );

  // --- footer caption --------------------------------------------------------
  ctx.fillStyle = ink;
  ctx.textAlign = 'center';
  ctx.font = `18px ${displayFont}`;
  ctx.fillText('made with draw-by', out.width / 2, out.height - PAD - FOOTER_H / 2);

  // --- accent underline (neo-brutalist flourish) ------------------------------
  ctx.fillStyle = accent;
  ctx.fillRect(
    out.width / 2 - 90,
    PAD + 74,
    180,
    6
  );

  // --- download ---------------------------------------------------------------
  const url = out.toDataURL('image/png');
  const a = document.createElement('a');
  a.href = url;
  a.download = `draw-by-${(word || 'game').replace(/\s+/g, '-')}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}