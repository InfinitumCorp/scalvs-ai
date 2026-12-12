// Browser control for SCALVS agents: a real headless Chrome through Cloudflare
// Browser Rendering (wrangler.jsonc "browser" binding BROWSER). One browser per
// agent run; every call returns what the page shows now plus a screenshot.
// Public https sites only (checkUrl). Never types passwords or payment details:
// the agent is told so, and fields of type password are refused here.

import puppeteer from '@cloudflare/puppeteer';
import { checkUrl } from './_vault.js';

export const hasBrowser = (env) => Boolean(env?.BROWSER);

// Every browser call is bounded, so a stuck session fails fast instead of hanging the run.
const within = (ms, what, p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} timed out`)), ms))]);

const DESCRIPTION = 'Control a real web browser. Opens a page (url), optionally performs steps on it in order '
  + '(click a CSS selector or visible text, type text into a field, press a key, scroll, wait), then returns the page title, URL, '
  + 'visible text, links and form fields, and takes a screenshot the user sees. Call it again without url to keep working on the same page. '
  + 'Never enter passwords, payment or identity details; never submit purchases, posts or messages: stop and ask the user instead.';

const SCHEMA = {
  type: 'object',
  properties: {
    url: { type: 'string', description: 'https URL to open. Omit to continue on the current page.' },
    steps: {
      type: 'array',
      description: 'Actions to perform in order.',
      items: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['click', 'type', 'press', 'scroll', 'wait'] },
          selector: { type: 'string', description: 'CSS selector, or text=Visible label for click' },
          text: { type: 'string', description: 'Text to type, or key name for press (e.g. Enter)' },
        },
        required: ['action'],
      },
    },
  },
};

async function snapshot(page) {
  return page.evaluate(() => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const text = (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').slice(0, 5000);
    const links = [...document.querySelectorAll('a[href]')].filter(vis).slice(0, 25)
      .map((a) => `${(a.innerText || a.getAttribute('aria-label') || '').trim().slice(0, 60)} -> ${a.href}`);
    const fields = [...document.querySelectorAll('input,textarea,select,button')].filter(vis).slice(0, 25).map((el) => {
      const id = el.id ? `#${el.id}` : el.name ? `${el.tagName.toLowerCase()}[name="${el.name}"]` : el.tagName.toLowerCase();
      const label = el.getAttribute('aria-label') || el.placeholder || el.innerText || el.value || '';
      return `${id} (${el.type || el.tagName.toLowerCase()}) ${String(label).trim().slice(0, 50)}`;
    });
    return { title: document.title, url: location.href, text, links, fields };
  });
}

// Fields the agent must never fill: passwords, one-time codes and payment card details. autocomplete
// "current-password" / "new-password" count too (show-password toggles turn the type to text). The \b below
// was a literal backspace character, so a sectioned token like "section-pay cc-number" wasn't caught.
export const SECRET_FIELD = (type, autocomplete) => /password/i.test(type || '') || /password|one-time-code|^cc-|\bcc-(number|csc|exp)/i.test(autocomplete || '');

// The focused element's input type and autocomplete hint.
const focusedField = (page) => page.evaluate(() => {
  const el = document.activeElement;
  return [el?.type || '', el?.getAttribute?.('autocomplete') || ''];
});

async function step(page, s) {
  if (!s || typeof s !== 'object') throw new Error('Each step is an object with an action');
  const sel = String(s.selector || '');
  if (s.action === 'click') {
    if (sel.startsWith('text=')) {
      const label = sel.slice(5).trim();
      const ok = await page.evaluate((t) => {
        const el = [...document.querySelectorAll('a,button,[role=button],input[type=submit],label,summary')]
          .find((e) => (e.innerText || e.value || '').trim().toLowerCase().includes(t.toLowerCase()));
        if (el) { el.click(); return true; }
        return false;
      }, label);
      if (!ok) throw new Error(`No clickable element with text "${label}"`);
    } else {
      await page.click(sel);
    }
    await page.waitForNetworkIdle({ idleTime: 400, timeout: 5000 }).catch(() => {});
  } else if (s.action === 'type') {
    const [type, auto] = await page.$eval(sel, (el) => [el.type || '', el.getAttribute('autocomplete') || '']).catch(() => { throw new Error(`No field ${sel}`); });
    if (SECRET_FIELD(type, auto)) throw new Error('Refused: the agent never types into password fields. Ask the user to do it.');
    // Keys go to whatever is focused after focusing `sel`: a label or other element that can't take focus
    // leaves an earlier-clicked password field focused (and a label focuses its own input), so the
    // focused element is checked too before any key is sent.
    await page.focus(sel);
    const [ftype, fauto] = await focusedField(page);
    if (SECRET_FIELD(ftype, fauto)) throw new Error('Refused: the agent never types into password fields. Ask the user to do it.');
    await page.keyboard.type(String(s.text || ''), { delay: 10 });
  } else if (s.action === 'press') {
    // Keys go to the focused element: a click on a password field followed by single-key presses
    // must not fill it in one character at a time.
    const [type, auto] = await focusedField(page);
    if (SECRET_FIELD(type, auto)) throw new Error('Refused: the agent never types into password or payment fields. Ask the user to do it.');
    await page.keyboard.press(String(s.text || 'Enter'));
    await page.waitForNetworkIdle({ idleTime: 400, timeout: 5000 }).catch(() => {});
  } else if (s.action === 'scroll') {
    await page.evaluate(() => window.scrollBy(0, window.innerHeight * 0.9));
  } else if (s.action === 'wait') {
    await new Promise((r) => setTimeout(r, 1500));
  }
}

// Returns { tool, close, shots } for the tool loop. shots collects screenshots (data URLs).
// `launch` is for tests; production starts Chrome through the BROWSER binding.
export function browserTool(env, { launch = (binding, opts) => puppeteer.launch(binding, opts), timeoutMs = 60000 } = {}) {
  let browser = null;
  let page = null;
  const shots = [];
  const tool = {
    name: 'browser',
    label: 'Browser · browse',
    description: DESCRIPTION,
    inputSchema: SCHEMA,
    run: async (args = {}) => {
      try {
        return await within(timeoutMs, 'The browser step', go(args));
      } catch (e) {
        // A step that timed out may still be driving the page; don't let the next call share it.
        if (e?.message === 'The browser step timed out' && !dead) {
          dead = 'a step timed out';
          const b = browser; browser = null; page = null;
          b?.close().catch(() => {});
        }
        throw e;
      }
    },
  };
  // Public https pages only, checked after every navigation: a page that redirects (or a click that
  // leads) to a private or plain-http address is left before anything else is done on it.
  async function guard() {
    try { checkUrl(page.url(), env); } catch (e) {
      await page.goto('about:blank').catch(() => {});
      throw e;
    }
  }
  let dead = null; // once the browser fails to start, later calls fail at once
  async function go(args) {
      if (dead) throw new Error(`The browser is unavailable (${dead}). Use web_search instead.`);
      if (!browser) {
        try {
          browser = await within(20000, 'Starting the browser', launch(env.BROWSER, { keep_alive: 60000 }));
        } catch (e) { dead = e.message; throw e; }
        page = await browser.newPage();
        await page.setViewport({ width: 1280, height: 800 });
      }
      if (args.url) {
        checkUrl(args.url, env);
        await page.goto(args.url, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await guard();
      } else if (page.url() === 'about:blank') {
        throw new Error('Open a page first: pass url.');
      }
      const log = [];
      for (const s of (Array.isArray(args.steps) ? args.steps : []).slice(0, 10)) {
        await guard();
        try { await step(page, s); log.push(`ok: ${s.action} ${s.selector || s.text || ''}`); } catch (e) { log.push(`failed: ${s?.action} ${s?.selector || ''}: ${e.message}`); break; }
      }
      await guard(); // a redirect to a private address ends the session
      const snap = await snapshot(page);
      const img = await page.screenshot({ type: 'jpeg', quality: 55 });
      shots.push({ url: snap.url, title: snap.title, image: `data:image/jpeg;base64,${Buffer.from(img).toString('base64')}` });
      return [
        `Page: ${snap.title} (${snap.url})`,
        log.length ? `Steps:\n${log.join('\n')}` : '',
        `Visible text:\n${snap.text}`,
        `Links:\n${snap.links.join('\n')}`,
        `Fields and buttons:\n${snap.fields.join('\n')}`,
      ].filter(Boolean).join('\n\n');
  }
  return { tool, shots, close: async () => { try { await within(5000, 'Closing', browser?.close()); } catch { /* already closed */ } } };
}
