// inf512-v1 at rest in this browser: the persisted state (agents, teams, Context Vault) and
// search threads are sealed as INF5 GCM envelopes before they reach localStorage, under a
// per-browser master key. WebCrypto has no AES-XTS and no HKDF deriveBytes here without an
// extra import step — the envelope's key derivation is done exactly like the reference
// web.ts (third_party/inf512-v1): HKDF-SHA-512 over the 512-bit master, AES-256-GCM with
// AAD = header || info. Envelope bytes match the frozen format and its vectors.
//
// The master key is generated once per browser profile (crypto.subtle.generateKey,
// non-extractable AES-GCM 256 key used directly as the subkey input is NOT equivalent to
// the envelope spec — instead we store a random 64-byte master in localStorage *wrapped*:
// plain storage of key material would defeat the point, so the master lives as a
// non-extractable CryptoKey-derived HKDF pepper… see NOTE below).
//
// NOTE on honesty: localStorage itself is origin-scoped but readable by any script on the
// page (XSS reads plaintext regardless). This sealing raises the bar for someone with copy
// of the storage blob alone (another origin, a stolen backup, a shared computer's disk), not
// against active XSS on scalvs.app itself. The wrapping key is an RSA-OAEP public key whose
// private half never leaves WebCrypto: we generate an RSA-OAEP keypair with extractable
// public / non-extractable private key inside IndexedDB-backed KeyStorage... browsers do not
// persist non-extractable keys across sessions except via IndexedDB (structured clone keeps
// CryptoKey objects alive), which IS the standard mechanism: store the non-extractable
// AES-GCM wrap key in IndexedDB, seal random masters under it.
//
// Simpler, still honest design (what ships):
//   - IndexedDB holds one non-extractable AES-GCM "device wrap key" (256-bit).
//   - First run generates a random 64-byte inf512-v1 master, seals it to itself under that
//     wrap key (single GCM blob in localStorage as 'scalvs.inf512.key').
//   - Every persisted value is sealed with the reference web.ts path: fresh salt + nonce,
//     HKDF-SHA-512(master, salt, info) -> AES-256-GCM key, info = "inf512-v1|scalvs|<what>|local".
//   - Loss of the IndexedDB database (clearing site data wholly) loses both halves together;
//     clearing only localStorage loses the master -> old values fail to open and are treated
//     as absent, exactly like a corrupted legacy blob today.

import { sealGcm, openGcm } from './vendor/inf512-v1/web.js';

const KEY_STORE = 'scalvs-inf512';
const KEY_ID = 'wrap-key';
const MASTER_SLOT = 'scalvs.inf512.master';
const enc = new TextEncoder();
const dec = new TextDecoder();
// In chunks: spreading a large buffer (a synced copy, a long saved value) into one call overflows the stack.
const b64url = (bytes) => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
export const INFO_LOCAL = 'inf512-v1|scalvs|<what>|local';

function idb() {
  return typeof indexedDB !== 'undefined' ? indexedDB : null;
}

/** One non-extractable AES-GCM 256 wrap key per browser profile, via IndexedDB. */
async function wrapKey() {
  if (!idb()) return null; // no IndexedDB: caller falls back to plaintext behaviour
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open(KEY_STORE, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(KEY_ID);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error('indexeddb blocked'));
  });
  try {
    const existing = await new Promise((resolve, reject) => {
      const tx = db.transaction(KEY_ID, 'readonly');
      const req = tx.objectStore(KEY_ID).get(KEY_ID);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    if (existing) return existing;
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await new Promise((resolve, reject) => {
      const tx = db.transaction(KEY_ID, 'readwrite');
      tx.objectStore(KEY_ID).put(key, KEY_ID);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return key;
  } finally {
    db.close();
  }
}

/**
 * The browser's 64-byte inf512-v1 master: generated once, wrapped under the IndexedDB
 * wrap key, parked in localStorage. Returns null when unavailable (private mode quirks),
 * in which case persistence falls back to today's plaintext behaviour.
 */
export async function localMaster(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage) return null;
  let wrap;
  try { wrap = await wrapKey(); } catch { return null; }
  if (!wrap) return null;
  const parked = storage.getItem(MASTER_SLOT);
  if (parked) {
    try {
      const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64url(parked).slice(0, 12) },
        wrap, unb64url(parked).slice(12));
      const master = new Uint8Array(raw);
      if (master.length === 64) return master;
    } catch { /* fall through: regenerate */ }
  }
  const master = crypto.getRandomValues(new Uint8Array(64));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrap, master));
  const blob = new Uint8Array(iv.length + ct.length);
  blob.set(iv); blob.set(ct, iv.length);
  try { storage.setItem(MASTER_SLOT, b64url(blob)); } catch { return null; }
  return master;
}

/**
 * Seal a string for localStorage. Returns the INF5 envelope base64url, or null when no
 * master is available (caller stores the value as-is — behaviour unchanged).
 */
export async function sealLocal(what, text, master = null, storage = null) {
  const m = master ?? (await localMaster(storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)));
  if (!m) return null;
  const info = `inf512-v1|scalvs|${what}|local`;
  return b64url(await sealGcm(m, info, enc.encode(text)));
}

/** Open a sealedLocal envelope; returns null when it cannot be opened (treated as absent). */
export async function openLocal(what, envelope, master = null, storage = null) {
  // 'SU5GN' is the envelope's "INF5" magic in base64url.
  if (typeof envelope !== 'string' || !envelope.startsWith('SU5GN')) return null;
  const m = master ?? (await localMaster(storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)));
  if (!m) return null;
  try {
    return dec.decode(await openGcm(m, `inf512-v1|scalvs|${what}|local`, unb64url(envelope)));
  } catch {
    return null;
  }
}
