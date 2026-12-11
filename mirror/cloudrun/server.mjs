// SCALVS.ai mirror: a reverse proxy to https://scalvs.app on Google Cloud Run.
// Some networks (for example in Russia) throttle Cloudflare, where scalvs.app
// lives; Google's run.app hosts stay reachable. See ../README.md.
import http from 'node:http';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const ORIGIN = 'https://scalvs.app';
// Hop-by-hop headers, plus Origin/Referer (Origin is set again below). The mirror's own
// client-IP headers are dropped too, so a visitor can't set them.
const DROP_REQ = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade',
  'proxy-connection', 'te', 'trailer', 'origin', 'referer', 'x-forwarded-host', 'forwarded',
  'x-scalvs-mirror-key', 'x-scalvs-client-ip']);
const DROP_RES = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-encoding',
  'content-length', 'alt-svc', 'strict-transport-security']);

/**
 * The visitor's IP. Google appends it to X-Forwarded-For (earlier entries come from the client and
 * can be forged), so it is the last entry when Cloud Run is reached directly. Behind a Google
 * external load balancer the LB adds its own address after it: set MIRROR_XFF_HOPS=2 there.
 */
export function clientIp(req, hops = Number(process.env.MIRROR_XFF_HOPS) || 1) {
  const list = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
  return list[list.length - Math.max(1, hops)] || req.socket?.remoteAddress || '';
}

/**
 * The request handler. With MIRROR_KEY set (the same value as the Worker's MIRROR_KEY secret) the
 * mirror tells scalvs.app who the visitor is, so its per-IP rate limit counts each visitor instead
 * of the mirror as one. When the visitor goes away (Stop, closed tab) the upstream request is
 * cancelled, so a streamed model answer stops too.
 */
export function createHandler({ origin = ORIGIN, mirrorKey = process.env.MIRROR_KEY || '', fetchImpl = globalThis.fetch, log = console.error } = {}) {
  return async function handle(req, res) {
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });
    try {
      // Only origin-form paths ("/..."): "@evil.example/x" or "//evil.example" would make
      // origin + req.url point at another host, turning the mirror into an open proxy.
      if (typeof req.url !== 'string' || !/^\/(?!\/)/.test(req.url) || new URL(req.url, origin).origin !== new URL(origin).origin) {
        res.writeHead(400, { 'content-type': 'text/plain' });
        return res.end('Bad request');
      }
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      const headers = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (!DROP_REQ.has(k)) headers[k] = Array.isArray(v) ? v.join(', ') : v;
      }
      // The API refuses a cross-site Origin. A page on the mirror itself is the same site as
      // scalvs.app, so its Origin is sent as scalvs.app's; any other Origin is passed on unchanged
      // and refused there (dropping it made every site's form posts look same-site). Host is set by
      // the browser; X-Forwarded-Host is not trusted for this.
      const sentOrigin = req.headers.origin;
      if (typeof sentOrigin === 'string' && sentOrigin) {
        let own = false;
        try { own = new URL(sentOrigin).host === String(req.headers.host || ''); } catch { /* "null" or not a URL */ }
        headers.origin = own ? new URL(origin).origin : sentOrigin;
      }
      if (mirrorKey) {
        const ip = clientIp(req);
        if (ip) { headers['x-scalvs-mirror-key'] = mirrorKey; headers['x-scalvs-client-ip'] = ip; }
      }
      // fetch() unpacks gzip and brotli but not zstd, which phones ask for; the
      // reply goes out unpacked (content-encoding is dropped below).
      headers['accept-encoding'] = 'gzip, br';
      const hasBody = !['GET', 'HEAD'].includes(req.method);
      const upstream = await fetchImpl(origin + req.url, {
        method: req.method,
        headers,
        body: hasBody ? Readable.toWeb(req) : undefined,
        duplex: hasBody ? 'half' : undefined,
        redirect: 'manual',
        signal: abort.signal,
      });
      const out = {};
      upstream.headers.forEach((v, k) => {
        if (DROP_RES.has(k) || k === 'set-cookie') return;
        out[k] = k === 'location' ? v.replace(/^https:\/\/(www\.)?scalvs\.app(?=\/|$)/i, 'https://' + host) : v;
      });
      const cookies = upstream.headers.getSetCookie?.() || [];
      if (cookies.length) out['set-cookie'] = cookies.map((c) => c.replace(/;\s*domain=[^;]*/i, ''));
      res.writeHead(upstream.status, out);
      if (!upstream.body || req.method === 'HEAD') return res.end();
      // Stream (SSE replies arrive piece by piece).
      for await (const chunk of upstream.body) {
        if (abort.signal.aborted) break;
        res.write(chunk);
      }
      res.end();
    } catch (error) {
      if (abort.signal.aborted) return; // the visitor left; nothing to answer
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('Mirror could not reach SCALVS.ai.');
      log(error);
    }
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const PORT = Number(process.env.PORT || 8080);
  http.createServer(createHandler()).listen(PORT, () => console.log(`mirror on :${PORT} → ${ORIGIN}`));
}
