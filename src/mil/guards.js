// SPDX-License-Identifier: Apache-2.0
// Shared checks for the MIL edition: secrets stay out of logs and URLs, and
// operator-configured hosts are https (http only on loopback).

export function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
}

/** A duty or ingest token: long enough to not be a placeholder, no whitespace. */
export function configuredSecret(value) {
  if (typeof value !== 'string') return null;
  if (value.length < 16 || value.length > 256) return null;
  if (!/^[A-Za-z0-9._~+/=-]+$/.test(value)) return null;
  return value;
}

/** Constant-time compare for equal-length secrets. A length mismatch is simply not a match. */
export function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function bearer(request) {
  const header = request?.headers?.get?.('authorization') || '';
  const match = /^Bearer ([A-Za-z0-9._~+/=-]{16,256})$/i.exec(header.trim());
  return match ? match[1] : '';
}

/**
 * Operator-configured URL. https only, except http to localhost or 127.0.0.1
 * for a local ODIN or model during development. Credentials in the URL are rejected
 * so a token cannot hide in ODIN_URL.
 */
export function publicHttpsUrl(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 300 || /[\s\\]/.test(raw)) return { ok: false };
  let url;
  try { url = new URL(raw); } catch { return { ok: false }; }
  if (url.username || url.password) return { ok: false };
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol === 'http:') return loopback ? { ok: true, url } : { ok: false };
  if (url.protocol !== 'https:') return { ok: false };
  return { ok: true, url };
}

/** Read a response body up to `max` bytes. Returns null if it is larger. */
export async function readCapped(response, max) {
  if (!response) return null;
  if (!response.body?.getReader) {
    const text = typeof response.text === 'function' ? await response.text() : '';
    return text.length > max ? null : text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bin = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bin.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bin);
}
