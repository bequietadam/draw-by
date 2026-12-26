// lobby.js — lobby behavior (PLAN step 14)
// Country picker widget (flag-only trigger + flag/name list; single source:
// /shared/countries.js), timezone auto-detect, profile validation, pairing
// buttons, timer selector (next-game-only), the persisted mode selector
// (A7: drawby.mode), and the timer:set rate-limit ban UI. Server-event wiring
// for game events lives in main.js (step 17); lobby-owned events are wired here.

import { COUNTRIES, countryFromTimezone } from '/shared/countries.js';

// Room-code alphabet locked in the Cross-step contract (no O/0/I/1).
const CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/;
const TIMER_VALUES = new Set([30, 60, 90, 210, null]);
const COUNTRY_BY_CODE = new Map(COUNTRIES.map((c) => [c.code, c]));

// Mode persistence (A7): localStorage key drawby.mode per device, default
// 'sync' — same try/catch style as drawby.deviceId in device.js. Invalid or
// absent values fall back to 'sync' (fail-safe, mirrors the server normalizer).
const MODE_KEY = 'drawby.mode';
const MODES = new Set(['sync', 'async']);

function loadMode() {
  try {
    const saved = localStorage.getItem(MODE_KEY);
    return MODES.has(saved) ? saved : 'sync';
  } catch {
    return 'sync'; // storage unavailable (private mode, etc.)
  }
}

function saveMode(mode) {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    /* storage unavailable → mode lives for this page load only */
  }
}

export function initLobby(net, { onPaired, onRoomCreated } = {}) {
  const $ = (id) => document.getElementById(id);
  const usernameInput = $('username-input');
  const countryTrigger = $('country-trigger');
  const countryList = $('country-list');
  const timerSelect = $('timer-select');
  const modeSelect = $('mode-select');
  const roomCodeInput = $('room-code');
  const statusEl = $('lobby-status');

  // A7: selector initializes from storage; changing it saves for the next
  // visit. Mode is read at click time, so a change while queued only affects
  // the NEXT match:quick / room:create.
  let selectedMode = loadMode();
  if (modeSelect) modeSelect.value = selectedMode;

  let selectedCode = ''; // selected country code (assumption 7: lives here)
  let manualCountry = false; // manual list pick always beats auto-detect
  let banTimer = null;

  const setStatus = (text) => {
    if (statusEl) statusEl.textContent = text ?? '';
  };

  // --- country widget ----------------------------------------------------
  // Flag element follows the ui.js setPlayer convention: flagUrl set →
  // <img class="flag-img">, else the emoji `flag` text.
  function buildFlag(c) {
    if (c.flagUrl) {
      const img = document.createElement('img');
      img.className = 'flag-img';
      img.src = c.flagUrl;
      img.alt = '';
      return img;
    }
    const span = document.createElement('span');
    span.textContent = c.flag ?? '';
    return span;
  }

  function populateCountries() {
    if (!countryList) return;
    for (const c of COUNTRIES) {
      const li = document.createElement('li');
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');
      li.dataset.code = c.code;
      li.appendChild(buildFlag(c));
      const name = document.createElement('span');
      name.textContent = c.name;
      li.appendChild(name);
      li.addEventListener('click', () => selectCountry(c.code));
      countryList.appendChild(li);
    }
  }

  // The trigger shows ONLY the selected flag — empty when nothing is picked.
  function renderTrigger() {
    if (!countryTrigger) return;
    countryTrigger.textContent = '';
    const entry = COUNTRY_BY_CODE.get(selectedCode);
    if (!entry) return;
    countryTrigger.appendChild(buildFlag(entry));
  }

  function closeCountryList() {
    if (!countryList) return;
    countryList.hidden = true;
    countryTrigger?.setAttribute('aria-expanded', 'false');
  }

  function selectCountry(code) {
    selectedCode = code;
    manualCountry = true; // manual override: never auto-overwritten again
    renderTrigger();
    for (const li of countryList?.querySelectorAll('li[data-code]') ?? []) {
      li.setAttribute('aria-selected', String(li.dataset.code === code));
    }
    closeCountryList();
  }

  // Auto-detect from the browser timezone; a manual pick opts out forever.
  function autoDetectCountry() {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const entry = countryFromTimezone(tz);
      if (entry && !manualCountry) {
        selectedCode = entry.code;
        renderTrigger();
      }
    } catch {
      /* no Intl timezone support → nothing selected */
    }
  }

  // --- validation -------------------------------------------------------
  function validateProfile() {
    const username = (usernameInput?.value ?? '').trim();
    const countryCode = selectedCode;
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
    sendProfileThen(profile, 'match:quick', { mode: selectedMode });
  });

  $('room-create')?.addEventListener('click', () => {
    const profile = validateProfile();
    if (!profile) return;
    setStatus('Creating room…');
    sendProfileThen(profile, 'room:create', { mode: selectedMode });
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

  // --- country widget wiring ----------------------------------------------
  countryTrigger?.addEventListener('click', () => {
    if (!countryList) return;
    countryList.hidden = !countryList.hidden;
    countryTrigger.setAttribute('aria-expanded', String(!countryList.hidden));
  });

  // Click outside the widget closes the list (trigger clicks stay inside it).
  document.addEventListener('click', (ev) => {
    const target = ev.target;
    if (target instanceof Element && target.closest('.country-widget')) return;
    closeCountryList();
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

  // --- mode selector (persisted per device, A7) ----------------------------
  modeSelect?.addEventListener('change', () => {
    const mode = MODES.has(modeSelect.value) ? modeSelect.value : 'sync';
    modeSelect.value = mode; // re-sync if the DOM ever drifts
    selectedMode = mode;
    saveMode(mode);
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
  autoDetectCountry();

  return { setStatus };
}