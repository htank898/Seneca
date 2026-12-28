// Picking part of the page: drag across words to highlight them, or drag from an empty spot
// (or across a picture) to draw a box. Also describes the pick so Claude can find it in the source.

const BLOCK = 'p,h1,h2,h3,h4,h5,h6,li,td,th,dt,dd,blockquote,figcaption,pre,caption,a,button,label,div,section,article';
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

function overText(d, x, y) {
  let node, offset;
  if (d.caretPositionFromPoint) { const p = d.caretPositionFromPoint(x, y); node = p?.offsetNode; offset = p?.offset; }
  else { const r = d.caretRangeFromPoint?.(x, y); node = r?.startContainer; offset = r?.startOffset; }
  if (node?.nodeType !== 3) return false;
  const range = d.createRange();
  range.setStart(node, Math.max(0, offset - 1));
  range.setEnd(node, Math.min(node.length, offset + 1));
  return [...range.getClientRects()].some((r) => x >= r.left - 6 && x <= r.right + 6 && y >= r.top - 3 && y <= r.bottom + 3);
}

export function startPicking(d, { busyTyping, onPress, onPick, onClick, onBox }) {
  let from = null, boxing = false;
  const w = d.defaultView;
  const at = (e) => ({ x: Math.min(from.x, e.clientX), y: Math.min(from.y, e.clientY), w: Math.abs(e.clientX - from.x), h: Math.abs(e.clientY - from.y) });

  d.addEventListener('pointerdown', (e) => {
    if (e.button || busyTyping(e.target)) return;
    // The scrollbar is not the page.
    if (e.clientX >= d.documentElement.clientWidth && e.target === d.documentElement) return;
    onPress(e.target);
    from = { x: e.clientX, y: e.clientY, target: e.target, text: overText(d, e.clientX, e.clientY) };
    boxing = false;
    if (!from.text) d.documentElement.setPointerCapture?.(e.pointerId);
  });
  d.addEventListener('mousedown', (e) => { if (from && !from.text) { e.preventDefault(); w.getSelection().removeAllRanges(); } });
  d.addEventListener('dragstart', (e) => e.preventDefault());
  d.addEventListener('pointermove', (e) => {
    if (!from || from.text) return;
    const b = at(e);
    if (boxing || b.w > 6 || b.h > 6) { boxing = true; onBox(b); }
  });
  const cancel = () => { from = null; onBox(null); };
  d.addEventListener('pointercancel', cancel);
  d.addEventListener('pointerup', (e) => {
    if (!from) return;
    const start = from;
    const box = boxing ? at(e) : null;
    cancel();
    if (box) { if (box.w > 6 && box.h > 6) onPick(boxAnchor(d, box)); return; }
    if (!start.text) {
      const pic = start.target.closest?.('img:not(.bg),svg,video,canvas');
      if (pic) return onPick({ els: [pic], block: null });
      return onClick();
    }
    // The browser finishes the selection after this event.
    setTimeout(() => {
      const sel = w.getSelection();
      if (sel.isCollapsed || !sel.toString().trim()) return onClick();
      const range = sel.getRangeAt(0).cloneRange();
      const el = nearest(range);
      sel.removeAllRanges();
      onPick({ range, els: [el], block: el, quote: range.toString() });
    });
  });
}

function nearest(range) {
  const c = range.commonAncestorContainer;
  return (c.nodeType === 1 ? c : c.parentElement).closest(BLOCK) || c.parentElement || c;
}

function boxAnchor(d, box) {
  const r = { left: box.x, top: box.y, right: box.x + box.w, bottom: box.y + box.h };
  const share = (el) => {
    const e = el.getBoundingClientRect();
    const over = Math.max(0, Math.min(e.right, r.right) - Math.max(e.left, r.left)) * Math.max(0, Math.min(e.bottom, r.bottom) - Math.max(e.top, r.top));
    return e.width && e.height ? over / (e.width * e.height) : 0;
  };
  // The outermost elements that are mostly inside the box.
  const els = [];
  (function visit(parent) {
    for (const el of parent.children) {
      if (el.classList?.contains('bg')) continue;
      const s = share(el);
      if (s > 0.55) els.push(el);
      else if (el.children.length) visit(el);
      else if (s > 0.15) els.push(el);
    }
  })(d.body);
  const under = d.elementsFromPoint(box.x + box.w / 2, box.y + box.h / 2).find((e) => !e.classList.contains('bg')) || d.body;
  const base = under.closest('.page') || d.documentElement;
  const o = base.getBoundingClientRect(), z = o.width / base.offsetWidth || 1;
  return {
    els: els.length ? els : [under === d.documentElement ? d.body : under], inside: els.length > 0, block: els.length === 1 && els[0].matches(BLOCK) ? els[0] : null, base,
    box: { x: Math.round((box.x - o.left) / z), y: Math.round((box.y - o.top) / z), w: Math.round(box.w / z), h: Math.round(box.h / z) },
  };
}

/** Where the pick is on screen right now. */
export function rects(a) {
  if (a.box) {
    if (!a.base.isConnected) return [];
    const o = a.base.getBoundingClientRect(), z = o.width / a.base.offsetWidth || 1;
    return [new DOMRect(o.left + a.box.x * z, o.top + a.box.y * z, a.box.w * z, a.box.h * z)];
  }
  if (a.range && !a.range.collapsed) {
    const list = [...a.range.getClientRects()].filter((r) => r.width > 1);
    // Whole elements inside the range report their own boxes over their text; keep the text.
    const lines = list.filter((r) => !list.some((o) => o !== r && o.height < r.height * 0.7 && o.left >= r.left - 1 && o.right <= r.right + 1 && o.top >= r.top - 1 && o.bottom <= r.bottom + 1));
    if (lines.length) return lines;
  }
  return a.els.filter((e) => e.isConnected).map((e) => e.getBoundingClientRect());
}

function pathTo(el) {
  const out = [];
  for (let e = el; e && e.parentElement && out.length < 6; e = e.parentElement) {
    const twins = [...e.parentElement.children].filter((c) => c.tagName === e.tagName);
    out.unshift(e.tagName.toLowerCase() + (e.id ? `#${e.id}` : '') + (twins.length > 1 ? ` (${twins.indexOf(e) + 1} of ${twins.length})` : ''));
  }
  return out.join(' > ');
}

export function describe(d, a) {
  const els = a.els.filter((e) => e.isConnected);
  const first = els[0];
  const out = { html: els.slice(0, 12).map((e) => (e === d.body ? '<body>' : e.outerHTML)) };
  if (first) {
    out.path = pathTo(first);
    // Which of several identical elements this is.
    const same = first === d.body ? [] : [...d.getElementsByTagName(first.tagName)].filter((e) => e.outerHTML === first.outerHTML);
    out.nth = Math.max(0, same.indexOf(first));
  }
  if (a.quote) out.quote = clip(a.quote.replace(/\s+/g, ' ').trim(), 3000);
  if (a.range && !a.range.collapsed && first?.contains(a.range.startContainer) && first.contains(a.range.endContainer)) {
    const before = d.createRange(), after = d.createRange();
    before.selectNodeContents(first); before.setEnd(a.range.startContainer, a.range.startOffset);
    after.selectNodeContents(first); after.setStart(a.range.endContainer, a.range.endOffset);
    out.before = before.toString().slice(-60); out.after = after.toString().slice(0, 60);
  }
  if (a.box) { out.box = a.box; if (!a.inside) out.html = [`(empty area inside) ${clip(first?.cloneNode(false).outerHTML || '', 400)}`]; }
  // The start is enough to find a very large element.
  if (!a.box) out.html = out.html.map((h) => (h.length > 6000 ? h.slice(0, 6000) : h));
  else out.html = out.html.map((h) => h.slice(0, 3000));
  return out;
}

/** The pictures under a box, as one png for Claude to look at. Undefined when there are none. */
export async function crop(d, a) {
  const [r] = rects(a);
  if (!r) return;
  const imgs = [...d.images].filter((i) => { const b = i.getBoundingClientRect(); return i.complete && i.naturalWidth && b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top; });
  if (!imgs.length) return;
  const k = Math.min(2, 1400 / Math.max(r.width, r.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, r.width * k); c.height = Math.max(1, r.height * k);
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  for (const i of imgs) {
    const b = i.getBoundingClientRect(), z = b.width / i.offsetWidth || 1;
    g.save();
    // A PDF background may be cut into slices; draw only this one's part.
    if (i.dataset.from) { g.beginPath(); g.rect(0, (b.top - r.top + i.dataset.from * z) * k, c.width, (i.dataset.to - i.dataset.from) * z * k); g.clip(); }
    g.drawImage(i, (b.left - r.left) * k, (b.top - r.top) * k, b.width * k, b.height * k);
    g.restore();
  }
  try { return c.toDataURL('image/png').split(',')[1]; } catch { /* a picture from another site cannot be read */ }
}
