// web/src/CountryPicker.jsx — country listbox port (PLAN-react-mvp step 7).
//
// Transcribe-first port of the hand-rolled country listbox in
// public/js/lobby.js, with NO logic change (research 03 §2:40 — the ARIA
// structure at lobby.js:80-91 "is already listbox-shaped"). Legacy sources:
//   - widget markup (index.html:23-28): div.country-widget > button trigger
//     (aria-haspopup="listbox", aria-expanded, aria-label="Pick a country")
//     + ul role="listbox" hidden.
//   - option rows (lobby.js:80-91 populateCountries): li role="option"
//     aria-selected data-code, flag element + name span, click → select.
//   - buildFlag (lobby.js:65-76): flagUrl set → <img class="flag-img"
//     alt="">, else the emoji `flag` text span.
//   - trigger shows ONLY the selected flag, empty when nothing is picked
//     (renderTrigger lobby.js:95-101; lookup via COUNTRY_BY_CODE :98 —
//     here a COUNTRIES.find, same shape).
//   - open/close toggle on trigger click (lobby.js:186-189).
//   - document-level click-outside close (lobby.js:193-197), ported as a
//     React effect with cleanup on unmount.
//   - timezone auto-select (autoDetectCountry lobby.js:120-131, called once
//     at init :258): countryFromTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone)
//     in a try/catch. Legacy's manualCountry opt-out (:111/:124) lives in
//     the PARENT here: auto-detect fires on mount only while `value` is
//     unset, so a manual pick (parent sets value) is never overwritten.
//
// Keyboard nav: lobby.js has NO keydown handling anywhere → NOT ported (plan
// step 7: "if not, do NOT add it").
//
// Controlled props: value (selected country code; null/undefined = nothing
// picked) / onChange(code) — replaces legacy's internal selectedCode
// (lobby.js:110). Country list source: same '@shared/countries' module
// lobby.js imports (lobby.js:8 — COUNTRIES + countryFromTimezone; the Vite
// alias maps it to shared/countries.js, web/vite.config.js:21).
// Pure view component: no network layer, no game bindings (plan step 7).
import { useEffect, useState } from 'react';
import { COUNTRIES, countryFromTimezone } from '@shared/countries';

// lobby.js:65-76 — flag element follows the ui.js setPlayer convention.
function buildFlag(c) {
  if (c.flagUrl) {
    return <img className="flag-img" src={c.flagUrl} alt="" />;
  }
  return <span>{c.flag ?? ''}</span>;
}

export default function CountryPicker({ value, onChange }) {
  // Legacy `selectedCode` (lobby.js:110) is controlled via the `value` prop.
  // Open/close is internal UI state, like legacy's `countryList.hidden`
  // (lobby.js:105/:188) — not part of the controlled selection API.
  const [open, setOpen] = useState(false);

  // renderTrigger lookup (lobby.js:98): COUNTRY_BY_CODE.get(selectedCode);
  // undefined when nothing is picked → trigger renders empty.
  const selected = COUNTRIES.find((c) => c.code === value);

  // Timezone auto-detect — lobby.js:120-131, run once at init (:258). The
  // legacy `manualCountry` guard (:124) is the parent's job here: auto-detect
  // fires on mount only while nothing is selected yet.
  useEffect(() => {
    if (value != null) return;
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const entry = countryFromTimezone(tz);
      if (entry) onChange(entry.code);
    } catch {
      /* no Intl timezone support → nothing selected */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Click outside the widget closes the list (trigger clicks stay inside it)
  // — document-level listener ported from lobby.js:193-197, with cleanup.
  useEffect(() => {
    const onDocumentClick = (ev) => {
      const target = ev.target;
      if (target instanceof Element && target.closest('.country-widget')) return;
      setOpen(false);
    };
    document.addEventListener('click', onDocumentClick);
    return () => document.removeEventListener('click', onDocumentClick);
  }, []);

  // lobby.js:109-117 selectCountry — manual pick opts out of auto-detect
  // forever (legacy manualCountry flag, :111); the parent owns that state.
  // Here: emit the code + close. aria-selected/trigger flag update via
  // re-render from the new `value`.
  const selectCountry = (code) => {
    onChange(code);
    setOpen(false);
  };

  // lobby.js:186-189 — toggle list hidden + aria-expanded.
  const toggleList = () => setOpen((o) => !o);

  return (
    <div className="country-widget">
      {/* Legacy ids restored: app.css scopes trigger/list styling via
          #country-trigger / #country-list (index.html:24,27). */}
      <button
        id="country-trigger"
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Pick a country"
        onClick={toggleList}
      >
        {selected ? buildFlag(selected) : null}
      </button>
      <ul id="country-list" role="listbox" hidden={!open}>
        {COUNTRIES.map((c) => (
          <li
            key={c.code}
            role="option"
            aria-selected={c.code === value}
            data-code={c.code}
            onClick={() => selectCountry(c.code)}
          >
            {buildFlag(c)}
            <span>{c.name}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}