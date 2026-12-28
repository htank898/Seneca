// The text format Claude answers in, and how a half-received answer is turned
// into a page that can already be shown.
//
//   @@FIND            @@DOCUMENT        @@NOTE
//   exact old html    whole new html    one plain sentence
//   @@REPLACE         @@END
//   new html
//   @@END

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/** Find `@@NAME` alone on a line at or after `from`. */
function marker(text, name, from) {
  const re = new RegExp(`(^|\\n)@@${name}[ \\t]*(?:\\r?\\n|$)`, 'g');
  re.lastIndex = Math.max(0, from - 1);
  const m = re.exec(text);
  return m && { start: m.index, end: m.index + m[0].length };
}

/** Drop a trailing newline plus anything that could be the start of a marker. */
const dropPartialMarker = (s) => s.replace(/(^|\r?\n)@{0,2}[A-Z]*$/, '');

export function parseAnswer(text) {
  const edits = [];
  let note = '';
  let pos = 0;
  for (;;) {
    const next = ['FIND', 'DOCUMENT', 'NOTE']
      .map((name) => ({ name, at: marker(text, name, pos) }))
      .filter((c) => c.at)
      .sort((a, b) => a.at.start - b.at.start)[0];
    if (!next) break;
    if (next.name === 'NOTE') {
      note = text.slice(next.at.end).replace(/\n@@\w*\s*$/, '').trim();
      break;
    }
    const edit = { find: null, replace: '', done: false };
    let bodyStart = next.at.end;
    if (next.name === 'FIND') {
      const mid = marker(text, 'REPLACE', bodyStart);
      if (!mid) break; // still receiving the old text: nothing to show yet
      edit.find = text.slice(bodyStart, Math.max(bodyStart, mid.start));
      bodyStart = mid.end;
    }
    const end = marker(text, 'END', bodyStart);
    if (end) {
      edit.replace = text.slice(bodyStart, Math.max(bodyStart, end.start));
      edit.done = true;
      edits.push(edit);
      pos = end.end;
    } else {
      edit.replace = dropPartialMarker(text.slice(bodyStart));
      edits.push(edit);
      break;
    }
  }
  // An answer with no markers at all is Claude talking, for example asking a question.
  if (!edits.length && !note && !/(^|\n)@@/.test(text)) note = text.trim();
  return { edits, note };
}

/** Where `find` is in `html`. Among several matches, the one nearest `hint` wins. */
export function locate(html, find, hint = -1) {
  if (!find.trim()) return null;
  let hits = [];
  for (let i = html.indexOf(find); i !== -1; i = html.indexOf(find, i + 1)) hits.push([i, i + find.length]);
  if (!hits.length) {
    // Same text, different line breaks or indentation.
    const loose = find.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
    for (const m of html.matchAll(new RegExp(loose, 'g'))) hits.push([m.index, m.index + m[0].length]);
  }
  if (!hits.length) return null;
  if (hits.length > 1) {
    if (hint < 0) return null;
    hits.sort((a, b) => Math.abs(a[0] - hint) - Math.abs(b[0] - hint));
  }
  return { start: hits[0][0], end: hits[0][1] };
}

/** True when changing text at `at` would leave a tag, stylesheet or script half-written. */
export function insideMarkup(html, at) {
  const before = html.slice(0, at);
  if (before.lastIndexOf('<') > before.lastIndexOf('>')) return true;
  const low = before.toLowerCase();
  return ['style', 'script', 'title'].some((t) => low.lastIndexOf(`<${t}`) > low.lastIndexOf(`</${t}`));
}

/** Make half-received html safe to show: no cut-off tag, every open tag closed. */
export function closeOpenTags(part) {
  let s = part.replace(/<[^>]*$/, '').replace(/&#?\w{0,10}$/, '');
  const open = [];
  for (const m of s.matchAll(/<(\/?)([a-zA-Z][\w-]*)[^>]*?(\/?)>/g)) {
    const tag = m[2].toLowerCase();
    if (VOID.has(tag) || m[3]) continue;
    if (!m[1]) open.push(tag);
    else {
      const i = open.lastIndexOf(tag);
      if (i !== -1) open.length = i;
    }
  }
  return s + open.reverse().map((t) => `</${t}>`).join('');
}
