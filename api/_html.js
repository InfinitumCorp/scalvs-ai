// HTML clean-up for pages we did not write (search results, linked pages, emails). Everything here
// is a single forward pass: a lazy regex such as /<nav\b[\s\S]*?<\/nav>/ rescans to the end of the
// page for every unclosed tag, so one crafted page could use up the whole request's CPU time.

/** Elements named in `names` ("nav|footer") that have a closing tag, in order, not overlapping. */
export function* elements(html, names) {
  const open = new RegExp(`<(${names})\\b`, 'gi');
  const unclosed = new Set(); // no closing tag from here on: later openings have none either
  let gt = -1;
  for (let m; (m = open.exec(html));) {
    const name = m[1].toLowerCase();
    if (unclosed.has(name)) continue;
    if (gt < open.lastIndex) gt = html.indexOf('>', open.lastIndex);
    if (gt < 0) return;
    const close = new RegExp(`</${name}\\s*>`, 'gi');
    close.lastIndex = gt + 1;
    const c = close.exec(html);
    if (!c) { unclosed.add(name); continue; }
    yield { start: m.index, openEnd: gt + 1, innerEnd: c.index, end: close.lastIndex };
    open.lastIndex = close.lastIndex;
  }
}

/** The inside of the first such element, or ''. */
export function firstInner(html, names) {
  for (const el of elements(html, names)) return html.slice(el.openEnd, el.innerEnd);
  return '';
}

/** The page without those elements and what is inside them. */
export function stripElements(html, names) {
  let out = '';
  let at = 0;
  for (const el of elements(html, names)) {
    out += `${html.slice(at, el.start)} `;
    at = el.end;
  }
  return out + html.slice(at);
}

export function stripComments(html) {
  let out = '';
  let at = 0;
  for (;;) {
    const start = html.indexOf('<!--', at);
    const end = start < 0 ? -1 : html.indexOf('-->', start + 4);
    if (end < 0) return out + html.slice(at);
    out += `${html.slice(at, start)} `;
    at = end + 3;
  }
}

export const stripTags = (html) => html.replace(/<[^<>]*>/g, ' ');
