// device.js — stable per-device id for draw-by (async play, doc 01 §1.2).
// Exposes getDeviceId(); localStorage key: drawby.deviceId. No network calls.

const DRAWBY_DEVICE_ID_KEY = 'drawby.deviceId';

function generateDeviceId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Math.random-based fallback (v4-shaped UUID).
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function getDeviceId() {
  let id = null;
  try {
    id = window.localStorage.getItem(DRAWBY_DEVICE_ID_KEY);
  } catch (e) {
    // localStorage unavailable (e.g. privacy mode) — fall through to a session id.
  }
  if (!id) {
    id = generateDeviceId();
    try {
      window.localStorage.setItem(DRAWBY_DEVICE_ID_KEY, id);
    } catch (e) {
      // Storage write failed; keep the generated id for this session.
    }
  }
  return id;
}

export { getDeviceId };

// Expose globally — plain script syntax so the file parses under any
// package.json module type (node --check must pass regardless).
if (typeof window !== 'undefined') {
  window.getDeviceId = getDeviceId;
}
if (typeof globalThis !== 'undefined') {
  globalThis.getDeviceId = getDeviceId;
}