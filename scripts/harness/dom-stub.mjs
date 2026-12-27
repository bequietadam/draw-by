// dom-stub.mjs — minimal headless DOM stub for the OLD public/js/game.js.
//
// PLAN step 4 (draw-by react-port). Per doc 04 §1.4 the game client's DOM
// surface is closed and enumerable, so a recording stub lets the
// pre-extraction game.js execute under plain Node (doc 04 §5.3). Every
// observable write — textContent/hidden/disabled/value/className, classList
// toggles, dataset, style, attributes, focus() calls, and canvas-ctx calls —
// is appended to a per-element mutation log AND a global ordered log, so the
// step-5 runner (run-game.mjs) and step-13 stub-diff can compare traces later.
//
// Node-only ESM, zero dependencies (plan assumption A6). No test framework:
// the --selftest uses plain node:assert.
//
// Usage:
//   import { createDomStub } from './dom-stub.mjs';
//   const stub = createDomStub();
//   const uninstall = stub.install();   // assigns document/window/localStorage…
//   …run game.js headless…
//   uninstall();
//
// Selftest: node scripts/harness/dom-stub.mjs --selftest

import { pathToFileURL } from 'node:url';

// The closed DOM write-target inventory, doc 04 §1.4 (ids in index.html).
export const DOM_IDS = Object.freeze([
  'canvas',
  'timer',
  'role-badge',
  'guess-input',
  'guess-form',
  'giveup-btn',
  'round-banner',
  'round-banner-text',
  'next-round-btn',
  'start-round-btn',
  'submit-drawing-btn',
  'feed',
  'round',
]);

// Screen sections ui.js showScreen() toggles (public/index.html).
export const SCREEN_IDS = Object.freeze(['screen-lobby', 'screen-game']);

// --------------------------------------------------------------------------
// recording
// --------------------------------------------------------------------------

function record(stub, el, kind, prop, value) {
  const entry = { seq: stub._seq++, el: el._label, kind, prop, value };
  el.mutations.push(entry);
  stub.mutations.push(entry);
  return entry;
}

// --------------------------------------------------------------------------
// selector matching (minimal: compound selectors only — doc 04 §1.4's surface)
// supports '#id', '.class', 'tag', '[attr]', '[attr="value"]' in any order.
// --------------------------------------------------------------------------

function camelCase(name) {
  return name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

function attrOf(el, name) {
  if (name === 'class') return el.className;
  if (name === 'id') return el.id;
  if (name in el.dataset) return el.dataset[name];
  return el._attrs[name] ?? null;
}

export function matchesSelector(el, selector) {
  const tokens = String(selector).match(/(\[[^\]]+\]|[.#]?[\w-]+)/g);
  if (!tokens || tokens.length === 0) return false;
  for (const tok of tokens) {
    if (tok.startsWith('#')) {
      if (el.id !== tok.slice(1)) return false;
    } else if (tok.startsWith('.')) {
      if (!el.classList.contains(tok.slice(1))) return false;
    } else if (tok.startsWith('[')) {
      const m = tok.match(/^\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]$/);
      if (!m) return false;
      const actual = attrOf(el, m[1]);
      if (actual === null || actual === undefined) return false;
      if (m[2] !== undefined && String(actual) !== m[2]) return false;
    } else if (el.tagName !== tok.toUpperCase()) {
      return false;
    }
  }
  return true;
}

// --------------------------------------------------------------------------
// fake element
// --------------------------------------------------------------------------

// Recorded property set with a stable backing cell (reads are silent).
function defineRecorded(el, prop, initial) {
  let store = initial;
  Object.defineProperty(el, prop, {
    get: () => store,
    set: (v) => {
      store = v;
      record(el._stub, el, 'set', prop, v);
    },
    enumerable: true,
    configurable: true,
  });
}

function makeClassList(stub, el) {
  const set = new Set();
  return {
    _set: set,
    add(...names) {
      for (const n of String(names[0] ?? '').split(/\s+/).filter(Boolean)) {
        if (!set.has(n)) {
          set.add(n);
          record(stub, el, 'classList.add', n, true);
        }
      }
    },
    remove(...names) {
      for (const n of String(names[0] ?? '').split(/\s+/).filter(Boolean)) {
        if (set.has(n)) {
          set.delete(n);
          record(stub, el, 'classList.remove', n, false);
        }
      }
    },
    toggle(name, force) {
      const n = String(name);
      const has = set.has(n);
      const want = force === undefined ? !has : Boolean(force);
      if (want && !has) {
        set.add(n);
        record(stub, el, 'classList.toggle', n, true);
      } else if (!want && has) {
        set.delete(n);
        record(stub, el, 'classList.toggle', n, false);
      }
      return want;
    },
    contains(name) {
      return set.has(String(name));
    },
    item(i) {
      return [...set][i] ?? null;
    },
    get length() {
      return set.size;
    },
  };
}

function makeDataset(stub, el) {
  const store = Object.create(null);
  return new Proxy(store, {
    get(t, p) {
      if (typeof p === 'symbol') return undefined;
      return t[p];
    },
    set(t, p, v) {
      if (typeof p === 'symbol') return false;
      record(stub, el, 'dataset.set', String(p), v);
      t[p] = v;
      return true;
    },
    deleteProperty(t, p) {
      if (typeof p === 'symbol') return false;
      record(stub, el, 'dataset.delete', String(p), undefined);
      delete t[p];
      return true;
    },
    has(t, p) {
      return p in t;
    },
  });
}

function makeStyle(stub, el) {
  const props = new Map();
  const target = {
    _props: props,
    setProperty(name, value) {
      const v = String(value);
      props.set(String(name), v);
      record(stub, el, 'style.setProperty', String(name), v);
    },
    removeProperty(name) {
      const old = props.get(String(name)) ?? '';
      props.delete(String(name));
      record(stub, el, 'style.removeProperty', String(name), old);
    },
    getPropertyValue(name) {
      return props.get(String(name)) ?? '';
    },
  };
  return new Proxy(target, {
    get(t, p) {
      return t[p];
    },
    set(t, p, v) {
      if (typeof p === 'symbol' || p in t) {
        t[p] = v;
        return true;
      }
      props.set(String(p), v);
      record(stub, el, 'style.set', String(p), v);
      return true;
    },
  });
}

// Recording 2d-context stub: every method call and property write is logged
// onto the canvas element's mutation log (doc 04 §1.4 `#canvas` row).
function makeCtx(stub, canvasEl) {
  const store = { canvas: canvasEl };
  return new Proxy(store, {
    get(t, prop) {
      if (typeof prop === 'symbol') return undefined;
      if (prop in t) return t[prop];
      const fn = (...args) => record(stub, canvasEl, 'ctx.call', String(prop), args);
      t[prop] = fn; // memoized no-op recorder
      return fn;
    },
    set(t, prop, value) {
      if (typeof prop === 'symbol') return false;
      record(stub, canvasEl, 'ctx.set', String(prop), value);
      t[prop] = value;
      return true;
    },
    has(t, prop) {
      return prop in t;
    },
  });
}

const TAG_FOR_ID = {
  canvas: 'canvas',
  'guess-form': 'form',
  'giveup-btn': 'button',
  'next-round-btn': 'button',
  'start-round-btn': 'button',
  'submit-drawing-btn': 'button',
};

function makeElement(stub, tag, opts = {}) {
  const el = {
    _stub: stub,
    _label: opts.label ?? `<${String(tag).toLowerCase()}>`,
    _attrs: Object.create(null),
    _listeners: [],
    tagName: String(tag).toUpperCase(),
    children: [],
    parentNode: null,
    mutations: [],
    id: opts.id ?? '',
    // geometry / scroll properties ui.js + game.js read or write
    scrollHeight: 0,
    scrollWidth: 0,
    scrollTop: 0,
    scrollLeft: 0,
    clientWidth: 0,
    clientHeight: 0,
    offsetWidth: 0,
    offsetHeight: 0,
  };

  // Recorded observable properties (doc 04 §1.4 + ui.js writes).
  defineRecorded(el, 'textContent', '');
  defineRecorded(el, 'hidden', false);
  defineRecorded(el, 'disabled', false);
  defineRecorded(el, 'value', '');
  defineRecorded(el, 'src', '');
  defineRecorded(el, 'alt', '');
  defineRecorded(el, 'width', 0);
  defineRecorded(el, 'height', 0);

  // className writes sync into classList (matches real-DOM semantics).
  Object.defineProperty(el, 'className', {
    get: () => [...el.classList._set].join(' '),
    set: (v) => {
      el.classList._set.clear();
      for (const n of String(v ?? '').split(/\s+/).filter(Boolean)) {
        el.classList._set.add(n);
      }
      record(stub, el, 'set', 'className', v);
    },
    enumerable: true,
    configurable: true,
  });

  el.classList = makeClassList(stub, el);
  el.dataset = makeDataset(stub, el);
  el.style = makeStyle(stub, el);

  el.appendChild = (child) => {
    el.children.push(child);
    child.parentNode = el;
    record(stub, el, 'appendChild', child._label, undefined);
    return child;
  };
  el.removeChild = (child) => {
    const i = el.children.indexOf(child);
    if (i >= 0) {
      el.children.splice(i, 1);
      child.parentNode = null;
      record(stub, el, 'removeChild', child._label, undefined);
    }
    return child;
  };
  el.contains = (child) => el.children.includes(child);

  el.querySelector = (selector) => el.querySelectorAll(selector)[0] ?? null;
  el.querySelectorAll = (selector) => {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matchesSelector(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(el);
    return out;
  };

  el.addEventListener = (type, fn) => {
    el._listeners.push({ type: String(type), fn });
    record(stub, el, 'addEventListener', String(type), undefined);
  };
  el.removeEventListener = (type, fn) => {
    el._listeners = el._listeners.filter(
      (l) => !(l.type === String(type) && (fn === undefined || l.fn === fn)),
    );
    record(stub, el, 'removeEventListener', String(type), undefined);
  };
  el.dispatchEvent = (event) => {
    record(stub, el, 'dispatchEvent', String(event?.type ?? ''), undefined);
    for (const l of el._listeners) {
      if (l.type === String(event?.type)) l.fn(event);
    }
    return true;
  };

  el.setAttribute = (name, value) => {
    el._attrs[String(name)] = String(value);
    record(stub, el, 'setAttribute', String(name), value);
  };
  el.getAttribute = (name) => attrOf(el, String(name));
  el.removeAttribute = (name) => {
    delete el._attrs[String(name)];
    record(stub, el, 'removeAttribute', String(name), undefined);
  };
  el.hasAttribute = (name) => attrOf(el, String(name)) !== null;

  el.focus = () => {
    record(stub, el, 'focus', undefined, undefined);
  };
  el.blur = () => {
    record(stub, el, 'blur', undefined, undefined);
  };
  el.click = () => {
    record(stub, el, 'click', undefined, undefined);
    el.dispatchEvent({ type: 'click' });
  };

  // Canvas: 800×600 client box (game.js:95-101 coordinate mapping) + ctx.
  el.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 800,
    bottom: 600,
    width: 800,
    height: 600,
  });
  if (el.tagName === 'CANVAS') {
    el.getContext = (type) => {
      if (String(type) !== '2d') return null;
      el._ctx ??= makeCtx(stub, el);
      return el._ctx;
    };
    el.toDataURL = () => 'data:image/png;base64,STUB';
  }

  stub.all.push(el);
  return el;
}

// --------------------------------------------------------------------------
// localStorage (Map-backed; device.js reads/writes 'drawby.deviceId')
// --------------------------------------------------------------------------

function makeLocalStorage(stub) {
  const map = new Map();
  // Log to the global mutation log only (no per-element log for storage).
  const log = (kind, prop, value) => {
    stub.mutations.push({ seq: stub._seq++, el: 'localStorage', kind, prop, value });
  };
  return {
    _map: map,
    get length() {
      return map.size;
    },
    getItem(key) {
      const k = String(key);
      const v = map.get(k);
      log('localStorage.getItem', k, v ?? null);
      return v ?? null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
      log('localStorage.setItem', String(key), value);
    },
    removeItem(key) {
      map.delete(String(key));
      log('localStorage.removeItem', String(key), undefined);
    },
    clear() {
      map.clear();
      log('localStorage.clear', undefined, undefined);
    },
    key(i) {
      return [...map.keys()][i] ?? null;
    },
  };
}

// --------------------------------------------------------------------------
// factory
// --------------------------------------------------------------------------

export function createDomStub(options = {}) {
  const stub = {
    // Global ordered mutation log (every element's entries also appear here).
    mutations: [],
    _seq: 0,
    elements: new Map(), // id -> element (doc 04 §1.4 + screens)
    all: [], // every element ever created (querySelectorAll search space)
    chips: [], // seeded .player-chip elements
    installed: false,

    install,
    uninstall,
    seedChips,
  };

  // -- seeded element tree -------------------------------------------------
  const documentStub = {
    getElementById(id) {
      return stub.elements.get(String(id)) ?? null;
    },
    createElement(tag) {
      return makeElement(stub, tag);
    },
    querySelector(selector) {
      return stub.all.find((el) => matchesSelector(el, selector)) ?? null;
    },
    querySelectorAll(selector) {
      return stub.all.filter((el) => matchesSelector(el, selector));
    },
    addEventListener() {},
    removeEventListener() {},
    documentElement: null, // assigned below
    body: null,
  };

  const body = makeElement(stub, 'body', { label: 'body' });
  const html = makeElement(stub, 'html', { label: 'documentElement' });
  documentStub.body = body;
  documentStub.documentElement = html;

  for (const id of [...DOM_IDS, ...SCREEN_IDS]) {
    const tag = TAG_FOR_ID[id] ?? 'div';
    const el = makeElement(stub, tag, { id, label: `#${id}` });
    stub.elements.set(id, el);
    body.appendChild(el);
  }

  // HUD containers ui.js setPlayer() needs (.game-hud → .hud-players).
  const hud = makeElement(stub, 'div', { label: '.game-hud' });
  hud.classList.add('game-hud');
  body.appendChild(hud);
  const hudPlayers = makeElement(stub, 'div', { label: '.hud-players' });
  hudPlayers.classList.add('hud-players');
  hud.appendChild(hudPlayers);
  stub._hudPlayers = hudPlayers;

  // Seed two player chips so querySelectorAll('.player-chip') is non-empty
  // out of the box (the step-5 runner may re-seed via stub.seedChips()).
  stub.seedChips([
    { slot: 'you', username: 'alice' },
    { slot: 'opponent', username: 'bob' },
  ]);

  function seedChips(list) {
    for (const child of [...hudPlayers.children]) hudPlayers.removeChild(child);
    stub.chips = [];
    for (const { slot, username } of list) {
      const chip = makeElement(stub, 'span', {
        label: `.player-chip[data-slot="${slot}"]`,
      });
      chip.className = 'player-chip';
      chip.dataset.slot = slot;
      chip.dataset.username = username ?? '';
      const name = makeElement(stub, 'span', { label: '.player-name' });
      name.className = 'player-name';
      name.textContent = username ?? '';
      chip.appendChild(name);
      const score = makeElement(stub, 'span', { label: '.player-score' });
      score.className = 'player-score';
      score.textContent = '0';
      chip.appendChild(score);
      hudPlayers.appendChild(chip);
      stub.chips.push(chip);
    }
  }

  // -- window-ish globals (minimal surface for device.js / lobby.js) -------
  const localStorageStub = makeLocalStorage(stub);
  const windowStub = {
    document: documentStub,
    localStorage: localStorageStub,
    location: {
      href: 'http://localhost/',
      search: '',
      hash: '',
      pathname: '/',
      origin: 'http://localhost',
      protocol: 'http:',
      host: 'localhost',
      hostname: 'localhost',
    },
    navigator: { userAgent: 'node-dom-stub', language: 'en-US', platform: 'node' },
    devicePixelRatio: 1,
    matchMedia(query) {
      return {
        matches: false,
        media: String(query),
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
      };
    },
    getComputedStyle() {
      return { getPropertyValue: () => '' };
    },
    history: {
      replaceState() {},
      pushState() {},
      back() {},
    },
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(cb) {
      return 0;
    },
    cancelAnimationFrame() {},
  };
  windowStub.window = windowStub;
  windowStub.self = windowStub;
  stub._document = documentStub;
  stub._window = windowStub;
  stub._localStorage = localStorageStub;

  // -- install / uninstall --------------------------------------------------
  const GLOBAL_NAMES = [
    'document',
    'window',
    'localStorage',
    'navigator',
    'matchMedia',
    'getComputedStyle',
    'history',
  ];

  function install() {
    const saved = [];
    for (const name of GLOBAL_NAMES) {
      const desc = Object.getOwnPropertyDescriptor(globalThis, name) ?? null;
      saved.push([name, desc]);
      try {
        Object.defineProperty(globalThis, name, {
          value:
            name === 'document' ? documentStub :
            name === 'window' ? windowStub :
            name === 'localStorage' ? localStorageStub :
            name === 'navigator' ? windowStub.navigator :
            name === 'matchMedia' ? windowStub.matchMedia :
            name === 'getComputedStyle' ? windowStub.getComputedStyle :
            windowStub.history,
          writable: true,
          configurable: true,
          enumerable: true,
        });
      } catch {
        // non-configurable pre-existing global — skip, keep running.
      }
    }
    stub._lastSaved = saved;
    stub.installed = true;
    return () => {
      uninstallImpl(saved);
      stub._lastSaved = undefined;
    };
  }

  function uninstallImpl(saved) {
    for (const [name, desc] of saved) {
      try {
        if (desc) Object.defineProperty(globalThis, name, desc);
        else delete globalThis[name];
      } catch {
        // ignore restore failures
      }
    }
    stub.installed = false;
  }

  function uninstall() {
    // Only restores globals installed by the most recent install().
    uninstallImpl(stub._lastSaved ?? []);
    stub._lastSaved = undefined;
  }

  return stub;
}

// --------------------------------------------------------------------------
// selftest (plain node:assert; exit 0 = pass)
// --------------------------------------------------------------------------

async function selftest() {
  const assert = (await import('node:assert')).default;
  const stub = createDomStub();
  const uninstall = stub.install();

  try {
    // 1. fake elements exist for every doc 04 §1.4 id.
    for (const id of DOM_IDS) {
      const el = globalThis.document.getElementById(id);
      assert.ok(el, `missing element #${id}`);
      assert.equal(el.id, id);
    }

    // 2. property writes are recorded (textContent/hidden/disabled/value).
    const timer = globalThis.document.getElementById('timer');
    timer.textContent = '5s';
    assert.ok(
      timer.mutations.some((m) => m.kind === 'set' && m.prop === 'textContent' && m.value === '5s'),
      'textContent write not recorded',
    );
    const form = globalThis.document.getElementById('guess-form');
    form.hidden = true;
    assert.ok(form.mutations.some((m) => m.kind === 'set' && m.prop === 'hidden' && m.value === true));
    const giveup = globalThis.document.getElementById('giveup-btn');
    giveup.disabled = true;
    assert.ok(giveup.mutations.some((m) => m.kind === 'set' && m.prop === 'disabled' && m.value === true));
    const input = globalThis.document.getElementById('guess-input');
    input.value = 'hello';
    assert.ok(input.mutations.some((m) => m.kind === 'set' && m.prop === 'value' && m.value === 'hello'));
    assert.equal(input.value, 'hello'); // read-back works

    // 3. focus() calls are recorded.
    input.focus();
    assert.ok(input.mutations.some((m) => m.kind === 'focus'));

    // 4. classList toggles are recorded; dataset writes are recorded.
    const chip = stub.chips[0];
    chip.classList.toggle('winner');
    assert.ok(chip.classList.contains('winner'));
    assert.ok(chip.mutations.some((m) => m.kind === 'classList.toggle' && m.prop === 'winner'));
    chip.dataset.username = 'carol';
    assert.equal(chip.dataset.username, 'carol');
    assert.ok(chip.mutations.some((m) => m.kind === 'dataset.set' && m.prop === 'username'));

    // 5. querySelectorAll('.player-chip') returns a chip list.
    const chips = globalThis.document.querySelectorAll('.player-chip');
    assert.ok(Array.isArray(chips) && chips.length >= 2, 'expected seeded chip list');
    assert.ok(chips.every((c) => typeof c.dataset.username === 'string'));

    // 6. #canvas.getContext('2d') returns a recording stub ctx.
    const ctx = globalThis.document.getElementById('canvas').getContext('2d');
    assert.ok(ctx, 'no 2d context');
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(4, 4);
    ctx.stroke();
    ctx.clearRect(0, 0, 800, 600);
    ctx.lineCap = 'round';
    const canvasMut = globalThis.document.getElementById('canvas').mutations;
    assert.ok(canvasMut.some((m) => m.kind === 'ctx.call' && m.prop === 'moveTo'));
    assert.ok(canvasMut.some((m) => m.kind === 'ctx.call' && m.prop === 'stroke'));
    assert.ok(canvasMut.some((m) => m.kind === 'ctx.call' && m.prop === 'clearRect'));
    assert.ok(canvasMut.some((m) => m.kind === 'ctx.set' && m.prop === 'lineCap'));

    // 7. style + attribute writes are recorded (ui.js setTimer path).
    timer.style.setProperty('--timer-fraction', '0.5');
    assert.ok(timer.mutations.some((m) => m.kind === 'style.setProperty' && m.prop === '--timer-fraction'));
    timer.removeAttribute('data-state');
    assert.ok(timer.mutations.some((m) => m.kind === 'removeAttribute' && m.prop === 'data-state'));

    // 8. ui.js imports cleanly with the stub globals installed and runs.
    const ui = await import(new URL('../../public/js/ui.js', import.meta.url).href);
    ui.showScreen('screen-game');
    assert.equal(globalThis.document.getElementById('screen-game').hidden, false);
    assert.equal(globalThis.document.getElementById('screen-lobby').hidden, true);
    ui.setPlayer('you', { username: 'alice', flag: '🇦' });
    ui.setPlayer('you', { username: 'alice', flagUrl: 'data:image/svg+xml;stub' });
    ui.setPlayer('opponent', { username: 'bob', flag: '🇧' });
    ui.pushFeed('hello feed');
    const feed = globalThis.document.getElementById('feed');
    assert.ok(feed.children.length >= 1, 'pushFeed appended nothing');
    assert.ok(feed.children.some((p) => p.textContent === 'hello feed'));
    ui.setTimer(0.5);
    assert.equal(globalThis.document.getElementById('timer').dataset.state, 'warn');
    ui.setTimer(null);
    assert.equal(globalThis.document.getElementById('timer').textContent, '∞');
    ui.setRound(3);
    assert.equal(globalThis.document.getElementById('round').textContent, 'Round 3');
    ui.setRole('drawer');
    assert.equal(globalThis.document.getElementById('role-badge').textContent, 'You draw!');
    ui.setRole('guesser');
    assert.equal(globalThis.document.getElementById('role-badge').textContent, 'You guess!');

    // 9. minimal localStorage + window globals present for device.js.
    assert.ok(globalThis.localStorage, 'no global localStorage');
    assert.ok(globalThis.window && globalThis.window.location, 'no global window/location');
    const device = await import(new URL('../../public/js/device.js', import.meta.url).href);
    assert.equal(typeof device.getDeviceId, 'function');
    const id = device.getDeviceId();
    assert.ok(typeof id === 'string' && id.length > 0, 'getDeviceId returned empty');
    assert.equal(globalThis.localStorage.getItem('drawby.deviceId'), id);
    assert.equal(globalThis.window.getDeviceId, device.getDeviceId); // dual export

    // 10. global mutation log aggregates everything, in order.
    assert.ok(stub.mutations.length > 0);
    assert.ok(
      stub.mutations.every((m, i) => i === 0 || m.seq >= stub.mutations[i - 1].seq),
      'global log not ordered',
    );
  } finally {
    uninstall();
  }

  // uninstall restored the pre-stub globals.
  assert.equal(typeof globalThis.document, 'undefined');
  assert.equal(typeof globalThis.window, 'undefined');

  console.log('dom-stub selftest: OK (all assertions passed)');
}

// --------------------------------------------------------------------------
// CLI entry
// --------------------------------------------------------------------------

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  if (process.argv.includes('--selftest')) {
    selftest().catch((err) => {
      console.error(err);
      process.exit(1);
    });
  } else {
    console.error('usage: node scripts/harness/dom-stub.mjs --selftest');
    process.exit(2);
  }
}