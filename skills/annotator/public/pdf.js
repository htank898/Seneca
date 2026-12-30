// PDF -> editable html that looks like the original.
// Text becomes real text in the PDF's own fonts, placed where it was.
// Everything else on the page (lines, shading, photos) becomes one picture behind it.
import * as pdfjs from './vendor/pdfjs/pdf.min.mjs';

const V = new URL('./vendor/pdfjs/', import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = `${V}pdf.worker.min.mjs`;
const PX = 96 / 72;
const r1 = (n) => Math.round(n * 10) / 10;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const base64 = (blob) => new Promise((ok, no) => {
  const f = new FileReader();
  f.onload = () => ok(f.result.slice(f.result.indexOf(',') + 1));
  f.onerror = () => no(f.error);
  f.readAsDataURL(blob);
});

/** Runs `draw` while every piece of text drawn on a canvas goes through `keep(call, i)`; false hides it. */
async function watchText(draw, keep) {
  const proto = CanvasRenderingContext2D.prototype;
  const { fillText, strokeText } = proto;
  let i = 0;
  const wrap = (original, stroke) => function (text, x, y, ...rest) {
    // Text on pdf.js's scratch canvases (font checks, transparent groups) is left alone and stays in the picture.
    if (!this.canvas.dataset?.page) return original.call(this, text, x, y, ...rest);
    const p = this.getTransform().transformPoint(new DOMPoint(x, y));
    const colour = stroke ? this.strokeStyle : this.fillStyle;
    if (keep({ x: p.x, y: p.y, colour: typeof colour === 'string' ? colour : null }, i++)) original.call(this, text, x, y, ...rest);
  };
  proto.fillText = wrap(fillText, false);
  proto.strokeText = wrap(strokeText, true);
  try { await draw(); } finally { proto.fillText = fillText; proto.strokeText = strokeText; }
}

function fallbackFonts(font) {
  const n = (font?.name || '').toLowerCase();
  if (/mono|courier|consol|menlo/.test(n) || font?.isMonospace) return '"Courier New", monospace';
  if (/helvetica|arial|sans|gothic|calibri|verdana|roboto|inter/.test(n)) return 'Helvetica, Arial, sans-serif';
  if (/times|serif|roman|garamond|georgia|cmr|minion/.test(n) || font?.isSerifFont) return '"Times New Roman", Times, serif';
  return font?.fallbackName === 'monospace' ? '"Courier New", monospace' : font?.fallbackName === 'serif' ? '"Times New Roman", Times, serif' : 'Helvetica, Arial, sans-serif';
}

/** Join pdf.js text runs into lines, then lines into blocks. All in css px from the page's top left. */
function layout(items, view, marks, scale) {
  const runs = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) { if (runs.length && it.str) runs.at(-1).spaceAfter = true; continue; }
    const m = pdfjs.Util.transform(view.transform, it.transform);
    const size = Math.hypot(m[2], m[3]) * PX;
    const angle = Math.atan2(m[1], m[0]);
    const x = m[4] * PX, y = m[5] * PX, w = it.width * PX;
    if (size < 1) continue;
    // Which drawn text is this? That gives the colour, and tells real text from invisible text.
    let colour = null, seen = false;
    const k = scale / PX;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    for (const mark of marks) {
      const dx = mark.x / k - x, dy = mark.y / k - y;
      const along = dx * cos + dy * sin, off = -dx * sin + dy * cos;
      if (Math.abs(off) < size * 0.5 && along > -size * 0.3 && along < w + size * 0.1) {
        mark.used = true; seen = true; colour ??= mark.colour;
      }
    }
    runs.push({ text: it.str, x, y, w, size, angle, font: it.fontName, colour: seen ? colour || '#000000' : null });
  }

  const lines = [];
  for (const r of runs) {
    const l = lines.at(-1);
    const p = l?.runs.at(-1);
    const gap = p && r.x - (p.x + p.w);
    if (p && !r.angle && !p.angle && Math.abs(p.y - r.y) < Math.max(p.size, r.size) * 0.35 && gap > -p.size * 0.4 && gap < p.size * 1.4 && !p.colour === !r.colour) {
      if ((p.spaceAfter || gap > p.size * 0.15) && !/\s$/.test(p.text) && !/^\s/.test(r.text)) p.text += ' ';
      l.runs.push(r);
      l.w = r.x + r.w - l.x;
      if (r.size > l.size) { l.size = r.size; l.y = r.y; }
    } else lines.push({ runs: [r], x: r.x, y: r.y, w: r.w, size: r.size, angle: r.angle });
  }

  const blocks = [];
  const bullet = /^\s*([•◦▪‣·–—-]|\(?\d{1,3}[.)]|\(?[a-z][.)])\s/i;
  for (const l of lines) {
    const b = blocks.at(-1);
    const p = b?.lines.at(-1);
    const step = p && l.y - p.y;
    const text = l.runs.map((r) => r.text).join('');
    const sameLook = p && Math.abs(p.size - l.size) < 0.6 && p.runs.at(-1).font === l.runs[0].font || p && Math.abs(p.size - l.size) < 0.6 && p.runs[0].font === l.runs[0].font;
    const joins = p && !l.angle && !p.angle && sameLook && !p.runs[0].colour === !l.runs[0].colour
      && step > l.size * 0.8 && step < l.size * 1.9
      && (!b.step || Math.abs(step - b.step) < 1.5)
      && (Math.abs(l.x - b.x) < 2 || (b.lines.length === 1 && b.x - l.x > 0 && b.x - l.x < l.size * 4 && p.w > l.size * 12))
      && !bullet.test(text)
      // A clearly short line ends its paragraph.
      && p.x + p.w > b.x + b.w * 0.6;
    if (joins) {
      b.lines.push(l);
      b.step ??= step;
      if (b.lines.length === 2) b.indent = b.x - l.x;
      b.x = Math.min(b.x, l.x);
      b.w = Math.max(b.w, l.x + l.w - b.x);
    } else blocks.push({ lines: [l], x: l.x, w: l.w, size: l.size, indent: 0 });
  }
  return blocks;
}

const ruler = document.createElement('canvas').getContext('2d');

function blockHtml(b, families) {
  const first = b.lines[0].runs[0];
  const fam = (f) => families.get(f).css;
  const lh = b.step || b.size * 1.2;
  ruler.font = `${b.size}px ${families.get(first.font).measure}`;
  const m = ruler.measureText('Hg');
  const top = b.lines[0].y - ((lh - (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)) / 2 + m.fontBoundingBoxAscent);

  const inner = b.lines.map((l) => {
    let natural = 0, spaces = 0;
    const html = l.runs.map((r) => {
      ruler.font = `${r.size}px ${families.get(r.font).measure}`;
      natural += ruler.measureText(r.text).width;
      spaces += (r.text.match(/ /g) || []).length;
      const css = [];
      if (r.font !== first.font) css.push(`font-family:${fam(r.font)}`);
      if (Math.abs(r.size - first.size) > 0.3) css.push(`font-size:${r1(r.size)}px`);
      if (r.colour && r.colour !== first.colour) css.push(`color:${r.colour}`);
      if (r.y < l.y - 1) css.push('vertical-align:super;line-height:0');
      return css.length ? `<span style="${css.join(';').replace(/"/g, "'")}">${esc(r.text)}</span>` : esc(r.text);
    }).join('');
    // Justified lines: stretch the spaces as the original did.
    const extra = spaces ? (l.w - natural) / spaces : 0;
    return Math.abs(extra * spaces) > 1.5 && Math.abs(extra) < b.size ? `<span style="word-spacing:${Math.round(extra * 100) / 100}px">${html}</span>` : html;
  }).join('<br>');

  const css = [`left:${r1(b.x)}px`, `top:${r1(top)}px`, `width:${r1(Math.max(b.w, b.lines.length > 1 ? 0 : b.w) + 1)}px`, `font:${r1(b.size)}px/${r1(lh)}px ${fam(first.font)}`];
  if (b.indent > 1) css.push(`text-indent:${r1(b.indent)}px`);
  if (first.colour && first.colour !== '#000000') css.push(`color:${first.colour}`);
  if (b.lines[0].angle) css.push(`transform:rotate(${Math.round(b.lines[0].angle * 1800 / Math.PI) / 10}deg)`, `transform-origin:0 ${r1(b.lines[0].y - top)}px`);
  return `<p class="fixed${first.colour ? '' : ' ghost'}" data-h="${r1(lh * b.lines.length)}" style="${css.join(';').replace(/"/g, "'")}">${inner}</p>`;
}

export async function pdfToHtml(buffer, name, onPage = () => {}) {
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer), fontExtraProperties: true, useSystemFonts: false,
    cMapUrl: `${V}cmaps/`, cMapPacked: true, standardFontDataUrl: `${V}standard_fonts/`, wasmUrl: `${V}wasm/`, iccUrl: `${V}iccs/`,
  });
  const pdf = await task.promise;
  const assets = [], families = new Map(), sizes = [], pages = [];

  for (let n = 1; n <= pdf.numPages; n++) {
    onPage(n, pdf.numPages);
    const page = await pdf.getPage(n);
    const view = page.getViewport({ scale: 1 });
    const scale = Math.min(3, Math.sqrt(16e6 / (view.width * view.height)));
    const big = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(big.width);
    canvas.height = Math.ceil(big.height);
    canvas.dataset.page = n;
    const paint = () => page.render({ canvas, viewport: big, intent: 'print' }).promise;

    const marks = [];
    await watchText(paint, (mark) => { marks.push(mark); return false; });
    const { items } = await page.getTextContent({ disableNormalization: true });
    const blocks = layout(items, view, marks, scale);
    // Text that is drawn but not part of the page's text, such as form fields, stays in the picture.
    if (marks.some((m) => !m.used)) await watchText(paint, (_, i) => !marks[i]?.used);

    for (const id of new Set(blocks.flatMap((b) => b.lines.flatMap((l) => l.runs.map((r) => r.font))))) {
      if (families.has(id)) continue;
      const font = page.commonObjs.has(id) ? page.commonObjs.get(id) : null;
      const fallback = fallbackFonts(font);
      const bold = font?.bold || font?.black, italic = font?.italic;
      if (font?.data && !font.isType3Font) {
        const file = `font-${families.size + 1}.${/woff/.test(font.mimetype || '') ? 'woff' : 'otf'}`;
        assets.push({ name: file, data: await base64(new Blob([font.data])) });
        families.set(id, { css: `pdf${families.size + 1}, ${fallback}`, measure: `"${font.loadedName}", ${fallback}`, face: `@font-face{font-family:pdf${families.size + 1};src:url(assets/${file})} /* ${(font.name || '').replace(/[^\w +-]/g, '')}${bold ? ', bold' : ''}${italic ? ', italic' : ''} */` });
      } else families.set(id, { css: fallback, measure: fallback, face: '' });
    }

    let bg = '';
    const pixels = new Uint32Array(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.buffer);
    const ink = inkBands(pixels, canvas.width, canvas.height, scale / PX);
    if (ink) {
      let blob = await new Promise((ok) => canvas.toBlob(ok, 'image/png'));
      let type = 'png';
      if (blob.size > 1.5e6) { blob = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', 0.9)); type = 'jpg'; }
      assets.push({ name: `page-${n}.${type}`, data: await base64(blob) });
      bg = `<img class="bg" data-ink="${ink}" src="assets/page-${n}.${type}" alt="">\n`;
    }
    canvas.width = canvas.height = 0;

    const w = r1(view.width * PX), h = r1(view.height * PX);
    let s = sizes.findIndex((z) => z.w === w && z.h === h);
    if (s === -1) s = sizes.push({ w, h }) - 1;
    pages.push(`<section class="page s${s + 1}" data-page="${n}">\n${bg}${blocks.map((b) => blockHtml(b, families)).join('\n')}\n</section>`);
    page.cleanup();
  }
  await task.destroy();

  const css = [
    ...[...families.values()].map((f) => f.face).filter(Boolean),
    ...sizes.map((z, i) => `@page s${i + 1}{size:${z.w}px ${z.h}px;margin:0}\n.s${i + 1}{page:s${i + 1};width:${z.w}px;height:${z.h}px}`),
    'body{margin:0}',
    '.page{position:relative;margin:0 auto;background:#fff;color:#000;break-after:page;overflow:hidden}',
    '.page:last-child{break-after:auto}',
    '.page p{position:absolute;margin:0;overflow-wrap:break-word}',
    '.page .fixed{white-space:pre}',
    '.page .ghost{color:transparent}',
    '.bg{position:absolute;left:0;top:0;width:100%;pointer-events:none}',
    '@media screen{body{background:#c6cac8;padding:28px 0}.page+.page{margin-top:28px}}',
    '@media print{*{print-color-adjust:exact;-webkit-print-color-adjust:exact}}',
  ].join('\n');
  return { html: `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>${esc(name)}</title>\n<style>\n${css}\n</style>\n</head>\n<body>\n${pages.join('\n')}\n</body>\n</html>`, assets };
}

/** Rows of the picture that are not white, as "top,bottom,left,right" in css px. */
function inkBands(pixels, width, height, k) {
  const bands = [];
  for (let y = 0; y < height; y++) {
    let l = -1, r = -1;
    for (let x = y * width, i = 0; i < width; i++) if (pixels[x + i] !== 0xffffffff && pixels[x + i] !== 0) { if (l < 0) l = i; r = i; }
    if (l < 0) continue;
    const b = bands.at(-1);
    if (b && y / k - b[1] < 6) { b[1] = y / k; b[2] = Math.min(b[2], l / k); b[3] = Math.max(b[3], r / k); } else bands.push([y / k, y / k, l / k, r / k]);
  }
  return bands.map((b) => [Math.floor(b[0]), Math.ceil(b[1]) + 1, Math.floor(b[2]), Math.ceil(b[3])].join()).join(' ');
}

/** The background picture, as slices of the original that have each moved down by some amount. */
function readSlices(page) {
  const first = page.querySelector('img.bg');
  if (!first?.dataset.ink) return null;
  const height = parseFloat(getComputedStyle(first).height) || page.clientHeight;
  const bands = first.dataset.ink.split(' ').map((b) => b.split(',').map(Number));
  const slices = [...page.querySelectorAll('img.bg')].map((i) => ({ from: Number(i.dataset.from || 0), to: Number(i.dataset.to || height), by: parseFloat(i.style.top) || 0 }));
  return { first, height, bands, slices, fills: [] };
}
function writeSlices(page, { first, height, slices, fills }) {
  page.querySelectorAll('img.bg').forEach((i) => i !== first && i.remove());
  let last = first;
  slices.forEach((s, n) => {
    const img = n ? first.cloneNode() : first;
    if (n) { img.removeAttribute('data-ink'); last.after(img, '\n'); last = img; }
    img.dataset.from = r1(s.from); img.dataset.to = r1(s.to);
    img.style.top = `${r1(s.by)}px`;
    img.style.clipPath = `inset(${r1(s.from)}px 0 ${r1(height - s.to)}px 0)`;
  });
  // Where shading or a vertical rule was cut, stretch the row of pixels at the cut across the gap.
  for (const f of fills) {
    const d = page.ownerDocument.createElement('div');
    d.className = 'bg';
    d.style.cssText = `top:${r1(f.top)}px;height:${r1(f.h + 1)}px;background:url("${first.getAttribute('src')}") 0 ${-Math.round(f.row * f.h)}px/100% ${Math.round(height * f.h)}px`;
    first.before(d, '\n');
  }
}

/**
 * After an edit, make room below any block that grew. White space further down absorbs what it can,
 * so a footer stays put when there is room, and the page gets longer only when there is none.
 */
export function settle(doc) {
  let changed = false;
  for (const page of doc.querySelectorAll('.page')) {
    const blocks = [...page.querySelectorAll(':scope > p')].map((el) => ({ el, x: el.offsetLeft, w: el.offsetWidth, top: el.offsetTop, h: el.offsetHeight }));
    const bg = readSlices(page);
    let cut = false;
    for (const b of blocks.sort((p, q) => p.top - q.top)) {
      if (b.el.style.transform) continue;
      const had = b.el.hasAttribute('data-h');
      const was = had ? parseFloat(b.el.dataset.h) : 0;
      const grew = b.h - was;
      if (grew < 2) continue;
      const line = b.top + was; // everything from here down makes room
      const across = (l, r) => l < b.x + b.w && r > b.x;
      const below = blocks.filter((o) => o !== b && !o.el.style.transform && o.top >= line - 3);
      // Where the picture's ink is on the page now.
      const ink = !bg ? [] : bg.slices.flatMap((s) => bg.bands.map(([t, e, l, r]) => ({ top: Math.max(t, s.from) + s.by, end: Math.min(e, s.to) + s.by, l, r })).filter((i) => i.end > i.top && i.end > line));
      const wholePage = ink.some((i) => across(i.l, i.r));
      const near = below.filter((o) => across(o.x, o.x + o.w));
      const moving = wholePage ? below : below.filter((o) => near.includes(o) || near.some((n) => Math.abs(n.top - o.top) < 5));

      // Walk down through what has to move, giving up shift to each wide gap.
      const rows = [...moving.map((o) => ({ top: o.top, end: o.top + o.h })), ...(wholePage ? ink.map((i) => ({ top: Math.max(i.top, line), end: i.end })) : [])].sort((p, q) => p.top - q.top);
      const steps = [{ at: line - 3, by: grew }];
      let end = line;
      for (const r of rows) {
        const gap = r.top - end;
        const by = steps.at(-1).by;
        if (gap > 40 && by > 0) steps.push({ at: r.top - 2, by: Math.max(0, by - (gap - 28)) });
        end = Math.max(end, r.end);
      }
      const shiftAt = (y) => steps.findLast((s) => y >= s.at)?.by || 0;
      for (const o of moving) {
        const by = shiftAt(o.top);
        if (by) { o.top += by; o.el.style.top = `${r1(o.top)}px`; }
      }
      if (wholePage) {
        const next = [];
        for (const s of bg.slices) {
          let from = s.from;
          for (const step of steps.map((t, i) => ({ y: (i ? t.at : line) - s.by }))) {
            if (step.y <= from || step.y >= s.to) continue;
            next.push({ from, to: step.y, by: s.by });
            from = step.y;
          }
          next.push({ from, to: s.to, by: s.by });
        }
        for (const s of next) if (s.from + s.by >= line - 0.5) s.by += shiftAt(s.from + s.by + 1);
        const row = next.find((s) => Math.abs(s.to + s.by - line) < 1);
        if (row && ink.some((i) => i.top < line - 1)) bg.fills.push({ top: line, h: grew, row: row.to - 1 });
        bg.slices = next;
        cut = true;
      }
      b.el.setAttribute('data-h', r1(b.h));
      changed = true;
    }
    if (cut) writeSlices(page, bg);
    const bottom = Math.max(0, ...blocks.map((b) => b.top + b.h), ...(cut ? bg.slices.flatMap((s) => bg.bands.filter((i) => i[1] > s.from && i[0] < s.to).map((i) => Math.min(i[1], s.to) + s.by)) : []));
    if (bottom > page.clientHeight + 1) { page.style.height = `${Math.ceil(bottom + 24)}px`; changed = true; }
  }
  return changed;
}
