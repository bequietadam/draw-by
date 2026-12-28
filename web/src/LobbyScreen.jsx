// web/src/LobbyScreen.jsx — lobby view port (PLAN-react-mvp step 8).
//
// Transcribe-first port of the Phase A lobby (username + country + mode/timer
// selects + Quick match, profile validation, mode persistence) with NO logic
// change; only the React shell around it is adapted. Legacy sources:
//   - markup (index.html:20-58): username-row (input + country widget),
//     Turn timer select, Mode select, Quick match button, room forms
//     (room-ui, :48-56), #lobby-status.
//   - mode persistence A7 (lobby.js:15-36): localStorage key 'drawby.mode',
//     default 'sync', try/catch fail-safe; read at init (:51-52), written on
//     change (:212-217).
//   - validation (lobby.js:134-149): trim → empty check → >20 check → country
//     check; identical messages, identical order.
//   - quick match (lobby.js:159-164) + sendProfileThen (lobby.js:152-156):
//     'profile:set' is emitted FIRST, then the action — the then-ordering is
//     the wire contract. The parent preserves it:
//       onQuickMatch(profile, { mode }) →
//         net.emit('profile:set', profile);
//         net.emit('match:quick', { mode });
//   - timer select (index.html:32-38 options; lobby.js:200-209 change gate):
//     raw 'null' → null, TIMER_VALUES membership check, status text.
//
// A10: NO socket access inside this component — callbacks via props only:
//   onQuickMatch(profile, payload)  profile = { username, countryCode },
//                                   payload = { mode } (match:quick shape).
//   onTimerChange(seconds|null)     parent maps to the 'timer:set' emit.
// Phase B step 14 — room forms (same then-ordering contract, lobby.js:166-183):
//   onCreateRoom(profile, payload)  payload = { mode } (room:create shape);
//     parent emits 'profile:set' THEN 'room:create' { mode }.
//   onJoinRoom(profile, payload)    payload = { code } (room:join shape);
//     parent emits 'profile:set' THEN 'room:join' { code }.
//   statusText (string|null)        parent-driven status text — App routes
//     room:error { reason } ('not-found' | 'full', handlers.js:1044,1068) to
//     the lobby status as "Couldn't rejoin — room not found/full"
//     (main.js:164-166); on change it overwrites the local status, mirroring
//     the legacy single #lobby-status element written by both local actions
//     and server handlers (lobby.js:58,241-254). null/undefined = no override.
import { useEffect, useState } from 'react';
import CountryPicker from './CountryPicker.jsx';

// lobby.js:18-19 — persistence key + valid modes (A7).
const MODE_KEY = 'drawby.mode';
const MODES = new Set(['sync', 'async']);

// lobby.js:12 — accepted timer values.
const TIMER_VALUES = new Set([30, 60, 90, 210, null]);

// lobby.js:11 — room code shape: 5 chars, no O/0/I/1 (main.js:56 duplicates it).
const CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/;

// lobby.js:21-28 loadMode — invalid/absent values fall back to 'sync'.
function loadMode() {
  try {
    const saved = localStorage.getItem(MODE_KEY);
    return MODES.has(saved) ? saved : 'sync';
  } catch {
    return 'sync'; // storage unavailable (private mode, etc.)
  }
}

// lobby.js:30-36 saveMode — storage unavailable → mode lives for this load.
function saveMode(mode) {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    /* storage unavailable → mode lives for this page load only */
  }
}

export default function LobbyScreen({
  onQuickMatch, onTimerChange, onCreateRoom, onJoinRoom, statusText
}) {
  // Legacy DOM state becomes React state: usernameInput (:40), selectedCode
  // (:54, now owned by CountryPicker's value prop), selectedMode (:51).
  const [username, setUsername] = useState('');
  const [countryCode, setCountryCode] = useState(null);
  const [selectedMode, setSelectedMode] = useState(loadMode);
  const [status, setStatus] = useState('');
  // Step 14 — room-code input state (index.html:53).
  const [roomCode, setRoomCode] = useState('');

  // Parent-driven status (A10 — App owns the socket and routes room:error
  // etc. here): when statusText changes it overwrites the local status,
  // mirroring legacy setStatus on the shared #lobby-status element.
  useEffect(() => {
    if (statusText !== null && statusText !== undefined) setStatus(statusText);
  }, [statusText]);

  // validateProfile — lobby.js:134-149, transcribed with NO logic change.
  const validateProfile = () => {
    const trimmed = (username ?? '').trim();
    if (!trimmed) {
      setStatus('Pick a username first.');
      return null;
    }
    if (trimmed.length > 20) {
      setStatus('Username must be 20 characters or fewer.');
      return null;
    }
    if (!countryCode) {
      setStatus('Pick a country.');
      return null;
    }
    return { username: trimmed, countryCode };
  };

  // Quick match click — lobby.js:159-164: validate, status, then the
  // profile:set-then-action sequence (contract comment at the top of file).
  // Legacy gates on click (no disabled state) — mirrored here.
  const handleQuickMatch = () => {
    const profile = validateProfile();
    if (!profile) return;
    setStatus('Matching…');
    if (onQuickMatch) onQuickMatch(profile, { mode: selectedMode });
  };

  // Room create click — lobby.js:166-171: validate, status, then the
  // profile:set-then-room:create sequence (onCreateRoom parent contract).
  const handleCreateRoom = () => {
    const profile = validateProfile();
    if (!profile) return;
    setStatus('Creating room…');
    if (onCreateRoom) onCreateRoom(profile, { mode: selectedMode });
  };

  // Room join click — lobby.js:173-183: validate profile, trim+uppercase the
  // code, CODE_RE gate with legacy message, status, then the
  // profile:set-then-room:join sequence (onJoinRoom parent contract).
  const handleJoinRoom = () => {
    const profile = validateProfile();
    if (!profile) return;
    const code = (roomCode ?? '').trim().toUpperCase();
    if (!CODE_RE.test(code)) {
      setStatus('Room code must be 5 characters (letters/digits, no O/0/I/1).');
      return;
    }
    setStatus('Joining room…');
    if (onJoinRoom) onJoinRoom(profile, { code });
  };

  // Mode select change — lobby.js:212-217: re-sync invalid values to 'sync',
  // update state, persist (A7).
  const handleModeChange = (ev) => {
    const mode = MODES.has(ev.target.value) ? ev.target.value : 'sync';
    setSelectedMode(mode);
    saveMode(mode);
  };

  // Timer select change — lobby.js:200-209: 'null' → null, TIMER_VALUES
  // gate, then status text. The emit itself belongs to the parent (A10).
  const handleTimerChange = (ev) => {
    const raw = ev.target.value;
    const seconds = raw === 'null' ? null : Number(raw);
    if (!TIMER_VALUES.has(seconds)) return;
    if (onTimerChange) onTimerChange(seconds);
    setStatus(
      seconds === null ? 'Timer: unlimited — applies to next game.'
        : `Timer: ${seconds}s — applies to next game.`
    );
  };

  // index.html:18 — legacy card; app.css:89-116 scopes label/input/select.
  return (
    <div className="lobby-panel">
      {/* index.html:20-29 — username row + country widget */}
      <div className="username-row">
        <input
          id="username-input"
          type="text"
          maxLength={20}
          autoComplete="nickname"
          placeholder="your name"
          value={username}
          onChange={(ev) => setUsername(ev.target.value)}
        />
        {/* Step 7 component; timezone auto-detect lives inside it. */}
        <CountryPicker value={countryCode} onChange={setCountryCode} />
      </div>

      {/* index.html:31-38 — default 60s (legacy `selected` attribute) */}
      <label htmlFor="timer-select">Turn timer</label>
      <select id="timer-select" defaultValue="60" onChange={handleTimerChange}>
        <option value="30">30s</option>
        <option value="60">60s</option>
        <option value="90">90s</option>
        <option value="210">210s</option>
        <option value="null">Unlimited</option>
      </select>

      {/* index.html:40-44 — mode options; value controlled by persisted mode */}
      <label htmlFor="mode-select">Mode</label>
      <select id="mode-select" value={selectedMode} onChange={handleModeChange}>
        <option value="sync">Sync — live</option>
        <option value="async">Async — turn-based</option>
      </select>

      {/* index.html:46 */}
      <button id="quick-match" type="button" onClick={handleQuickMatch}>
        Quick match
      </button>

      {/* index.html:48-56 — room forms (step 14) */}
      <div className="room-ui">
        <button id="room-create" type="button" onClick={handleCreateRoom}>
          Create room
        </button>
        <div className="join-row">
          <button id="room-join" type="button" onClick={handleJoinRoom}>
            Join room
          </button>
          <label htmlFor="room-code">Room code</label>
          {/* index.html:53-54 — maxlength 5 + autocapitalize characters */}
          <input
            id="room-code"
            type="text"
            maxLength={5}
            autocapitalize="characters"
            placeholder="ABC12"
            autoComplete="off"
            value={roomCode}
            onChange={(ev) => setRoomCode(ev.target.value)}
          />
        </div>
      </div>

      {/* index.html:58 */}
      <p id="lobby-status" role="status" aria-live="polite">{status}</p>
    </div>
  );
}