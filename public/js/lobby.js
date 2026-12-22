// lobby.js — lobby behavior (PLAN step 14)
// Country dropdown (single source: /shared/countries.js), timezone auto-detect,
// profile validation, pairing buttons, timer selector (next-game-only), and the
// timer:set rate-limit ban UI. Server-event wiring for game events lives in
// main.js (step 17); lobby-owned events are wired here.

import { COUNTRIES, countryFromTimezone } from '/shared/countries.js';

// Room-code alphabet locked in the Cross-step contract (no O/0/I/1).
const CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/;
const TIMER_VALUES = new Set([30, 60, 90, 210, null]);

export function initLobby(net, { onPaired, onRoomCreated } = {}) {
  const $ = (id) => document.getElementById(id);
  const usernameInput = $('username-input');
  const countrySelect = $('country-select');
  const timerSelect = $('timer-select');
  const roomCodeInput = $('room-code');
  const statusEl = $('lobby-status');

  let manualCountry = false; // manual dropdown selection always beats auto-detect
  let banTimer = null;

  const setStatus = (text) => {
    if (statusEl) statusEl.textContent = text ?? '';
  };

  // --- country dropdown ------------------------------------------------
  function populateCountries() {
    if (!countrySelect) return;
    for (const c of COUNTRIES) {
      const opt = document.createElement('option');
      opt.value = c.code;
      // flag emoji as text (flagUrl entries have flag: null → name only)
      opt.textContent = c.flag ? `${c.flag} ${c.name}` : c.name;
      countrySelect.appendChild(opt);
    }
  }

  // Auto-detect from the browser timezone; a manual change opts out forever.
  function autoDetectCountry() {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const entry = countryFromTimezone(tz);
      if (entry && !manualCountry && countrySelect) countrySelect.value = entry.code;
    } catch {
      /* no Intl timezone support → leave the placeholder selected */
    }
  }

  // --- validation -------------------------------------------------------
  function validateProfile() {
    const username = (usernameInput?.value ?? '').trim();
    const countryCode = countrySelect?.value ?? '';
    if (!username) {
      setStatus('Pick a username first.');
      return null;
    }
    if (username.length > 20) {
      setStatus('Username must be 20 characters or fewer.');
      return null;
    }
    if (!countryCode) {
      setStatus('Pick a country.');
      return null;
    }
    return { username, countryCode };
  }

  // profile:set first (server requires a profile for pairing), then the action.
  function sendProfileThen(profile, name, payload) {
    net.emit('profile:set', profile);
    net.emit(name, payload);
  }

  // --- buttons ----------------------------------------------------------
  $('quick-match')?.addEventListener('click', () => {
    const profile = validateProfile();
    if (!profile) return;
    setStatus('Matching…');
    sendProfileThen(profile, 'match:quick', undefined);
  });

  $('room-create')?.addEventListener('click', () => {
    const profile = validateProfile();
    if (!profile) return;
    setStatus('Creating room…');
    sendProfileThen(profile, 'room:create', undefined);
  });

  $('room-join')?.addEventListener('click', () => {
    const profile = validateProfile();
    if (!profile) return;
    const code = (roomCodeInput?.value ?? '').trim().toUpperCase();
    if (!CODE_RE.test(code)) {
      setStatus('Room code must be 5 characters (letters/digits, no O/0/I/1).');
      return;
    }
    setStatus('Joining room…');
    sendProfileThen(profile, 'room:join', { code });
  });

  // --- timer selector (next-game-only semantics) -------------------------
  timerSelect?.addEventListener('change', () => {
    const raw = timerSelect.value;
    const seconds = raw === 'null' ? null : Number(raw);
    if (!TIMER_VALUES.has(seconds)) return;
    net.emit('timer:set', { seconds });
    setStatus(
      seconds === null ? 'Timer: unlimited — applies to next game.'
        : `Timer: ${seconds}s — applies to next game.`
    );
  });

  // --- rate-limit ban: disable selector, count down, re-enable -----------
  net.on('timer:error', ({ remainingSeconds } = {}) => {
    const secs = Math.max(0, Math.ceil(remainingSeconds ?? 0));
    if (timerSelect) timerSelect.disabled = true;
    const banUntil = Date.now() + secs * 1000;
    if (banTimer) clearInterval(banTimer);
    const render = () => {
      const left = Math.max(0, Math.ceil((banUntil - Date.now()) / 1000));
      if (left <= 0) {
        clearInterval(banTimer);
        banTimer = null;
        if (timerSelect) timerSelect.disabled = false;
        setStatus('');
        return;
      }
      setStatus(`Timer changes paused — ${left}s left.`);
    };
    render();
    banTimer = setInterval(render, 1000);
  });

  // --- server responses ---------------------------------------------------
  net.on('profile:error', ({ reason } = {}) => {
    setStatus(`Profile rejected: ${reason ?? 'invalid'}.`);
  });

  net.on('paired', (payload) => {
    setStatus('');
    if (onPaired) onPaired(payload);
  });

  net.on('room:created', ({ code } = {}) => {
    if (roomCodeInput && code) roomCodeInput.value = code;
    setStatus(`Room code: ${code} — share it with a friend!`);
    if (onRoomCreated) onRoomCreated({ code });
  });

  // --- init ----------------------------------------------------------------
  populateCountries();
  countrySelect?.addEventListener('change', () => {
    manualCountry = true; // manual override: never auto-overwritten again
  });
  autoDetectCountry();

  return { setStatus };
}