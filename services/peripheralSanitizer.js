// Strip credentials, secrets, and stream URIs from cached peripheral metadata
// before storing or broadcasting CACHE_STAT over the public WebSocket listener.

const SENSITIVE_KEY_RE = /url|uri|rtsp|rtmp|stream|pass|pwd|secret|token|auth|cred|apikey|api_key|private_?key|access_?key|username|passwd|cookie|dsn|connection_?string/i;
const STREAM_URI_RE = /^(?:rtsp|rtsps|rtmp|rtmps):\/\//i;
const CREDENTIAL_URI_RE = /[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/\s@]+@/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeValue(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    if (STREAM_URI_RE.test(value) || CREDENTIAL_URI_RE.test(value)) {
      return undefined;
    }
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      const cleaned = sanitizeValue(item, depth + 1);
      if (cleaned !== undefined) {
        out.push(cleaned);
      }
    }
    return out;
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key) || SENSITIVE_KEY_RE.test(key)) {
        continue;
      }
      const cleaned = sanitizeValue(val, depth + 1);
      if (cleaned !== undefined) {
        out[key] = cleaned;
      }
    }
    return out;
  }
  return undefined;
}

/** Sanitize a peripheral info object, dropping credentials and stream URIs. */
function sanitizePeripheral(peripheral) {
  if (!peripheral || typeof peripheral !== 'object' || Array.isArray(peripheral)) {
    return {};
  }
  return sanitizeValue(peripheral, 0);
}

/** Sanitize a cached `stat` entry (`{ info: ... }`) before sending on CACHE_STAT. */
function sanitizeStatEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { info: {} };
  }
  return { info: sanitizePeripheral(entry.info) };
}

module.exports = {
  sanitizePeripheral,
  sanitizeStatEntry,
};
