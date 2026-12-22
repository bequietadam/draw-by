// ui.js — DOM helpers (PLAN step 13)
// All ids referenced here exist in public/index.html (step 9):
//   screen-lobby, screen-game, feed, round, timer, role-badge (+ .game-hud).

const SCREENS = ['screen-lobby', 'screen-game'];

/** Show exactly one screen section; hide the others. */
export function showScreen(id) {
  for (const name of SCREENS) {
    const el = document.getElementById(name);
    if (el) el.hidden = name !== id;
  }
}

/**
 * Render a player chip in the game HUD.
 * slot: 'you' | 'opponent'. profile: {username, flag, flagUrl}.
 * Flag rule (Cross-step contract): flagUrl set → <img src=flagUrl>,
 * else the flag emoji as text.
 */
export function setPlayer(slot, profile) {
  const hud = document.querySelector('.game-hud');
  if (!hud || !profile) return;
  let chip = hud.querySelector(`[data-slot="${slot}"]`);
  if (!chip) {
    chip = document.createElement('span');
    chip.className = 'player-chip';
    chip.dataset.slot = slot;
    hud.appendChild(chip);
  }
  chip.textContent = ''; // clear, then rebuild safely
  const name = document.createElement('span');
  name.className = 'player-name';
  name.textContent = profile.username ?? '';
  chip.appendChild(name);
  if (profile.flagUrl) {
    const img = document.createElement('img');
    img.src = profile.flagUrl;
    img.alt = profile.username ? `${profile.username} flag` : 'flag';
    img.className = 'player-flag';
    img.width = 24;
    img.height = 16;
    chip.appendChild(img);
  } else if (profile.flag) {
    const em = document.createElement('span');
    em.className = 'player-flag';
    em.textContent = profile.flag;
    chip.appendChild(em);
  }
}

/** Append one line to the game feed (auto-scrolls). */
export function pushFeed(text) {
  const feed = document.getElementById('feed');
  if (!feed) return;
  const p = document.createElement('p');
  p.textContent = String(text ?? '');
  feed.appendChild(p);
  feed.scrollTop = feed.scrollHeight;
}

/**
 * Timer bar (step 11 contract): setTimer(fraction) drives `#timer`.
 * fraction null → unlimited: show "∞", clear bar + state.
 * Otherwise: --timer-fraction = fraction (0..1); data-state
 * 'ok' (>0.5) | 'warn' (0.2–0.5] | 'danger' (≤0.2).
 */
export function setTimer(fraction) {
  const timer = document.getElementById('timer');
  if (!timer) return;
  if (fraction === null || fraction === undefined || Number.isNaN(fraction)) {
    timer.textContent = '∞';
    timer.style.removeProperty('--timer-fraction');
    timer.removeAttribute('data-state');
    return;
  }
  const clamped = Math.min(1, Math.max(0, fraction));
  timer.style.setProperty('--timer-fraction', String(clamped));
  timer.dataset.state = clamped > 0.5 ? 'ok' : clamped > 0.2 ? 'warn' : 'danger';
}

/** Round counter chip. */
export function setRound(n) {
  const round = document.getElementById('round');
  if (round) round.textContent = `Round ${n}`;
}

/** Role badge: 'drawer' → draw, 'guesser' → guess. */
export function setRole(role) {
  const badge = document.getElementById('role-badge');
  if (!badge) return;
  badge.textContent = role === 'drawer' ? 'You draw!' : 'You guess!';
}