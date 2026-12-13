// The visitor's address as proven by the Russia mirror (mirror/cloudrun). Its requests all arrive
// from the mirror's own address; when it proves itself with the MIRROR_KEY secret, its
// x-scalvs-client-ip header names the real visitor. Without MIRROR_KEY set the header is ignored.

// Constant-time string comparison (the mirror key is a secret).
function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** The visitor behind the mirror, or '' when the request does not prove one. */
export function mirrorVisitor(request, env) {
  const claimed = request?.headers?.get('x-scalvs-client-ip');
  if (!claimed || !sameSecret(request.headers.get('x-scalvs-mirror-key'), env?.MIRROR_KEY)) return '';
  const visitor = claimed.trim().slice(0, 64);
  return /^[0-9a-fA-F:.]+$/.test(visitor) ? visitor : '';
}
