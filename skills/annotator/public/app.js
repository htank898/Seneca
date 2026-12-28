import morphdom from './vendor/morphdom.js';
import { createDictation } from './dictation.js';
import { describe, rects, startPicking, crop } from './pick.js';

const $ = (id) => document.getElementById(id);
const frame = $('page'), margin = $('margin'), ink = $('ink');
const BLANK = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Untitled</title>
<style>
@page { size: letter; margin: 1in; }
body { max-width: 40rem; margin: 0 auto; padding: 4rem 2rem; font: 17px/1.6 Georgia, serif; color: #1a1a1a; }
h1, h2, h3 { line-height: 1.2; }
@media print { body { max-width: none; padding: 0; } }
</style>
</head>
<body>
<p><br></p>
</body>
</html>`;

let doc = null;        // the open document's record
let shown = 0;         // version on screen
let source = '';       // html of what is on screen
let live = null;       // html as Claude is changing it, or null
let liveRid = null;
let events = null;
let slips = [];        // {el, anchor, rid, whole}
let typing = null;     // {el, before, version, timer}
let settle = null;     // loaded with the pdf code, only when needed
let watching = false;  // follow Claude's edits by scrolling

const page = () => frame.contentDocument;
const newest = () => doc.versions.length;

// ---- Talking to the server ----
async function call(path, method = 'GET', data) {
  const res = await fetch(`/api/docs${path}`, { method, headers: data ? { 'content-type': 'application/json' } : {}, body: data && JSON.stringify(data) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Something went wrong.');
  return res;
}
const get = async (path, ...rest) => (await call(path, ...rest)).json();

let statusTimer;
function say(text, keep = false) {
  clearTimeout(statusTimer);
  $('status').textContent = text;
  if (text && !keep) statusTimer = setTimeout(() => say(''), 6000);
}
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { say(e.message); } };

// ---- Showing a document ----
function parse(html) { return new DOMParser().parseFromString(html, 'text/html'); }
const serialize = (d) => `<!DOCTYPE html>\n${d.documentElement.outerHTML}`;

/** Change the page on screen into `html`, touching only what differs. */
function show(html) {
  const next = parse(html);
  morphdom(page().documentElement, next.documentElement, { onBeforeElUpdated: (a, b) => !a.isEqualNode(b) });
  if (doc.kind === 'pdf') settle?.(page());
  draw();
}

const loadFrame = (src) => new Promise((ok) => {
  frame.onload = () => { frame.onload = null; prepare(); ok(); };
  frame.src = src;
});

/** Listeners and screen-only styles. Neither ends up in the document's source. */
function prepare() {
  const d = page(), w = frame.contentWindow;
  const sheet = new w.CSSStyleSheet();
  sheet.replaceSync(`::selection{background:#a11d1233}[contenteditable]{outline:2px solid #a11d12;outline-offset:4px}body[contenteditable]{outline:none}`);
  d.adoptedStyleSheets = [sheet];
  fit();
  w.addEventListener('scroll', draw, { passive: true, capture: true });
  w.addEventListener('wheel', () => { watching = false; }, { passive: true });
  d.addEventListener('click', (e) => { if (e.target.closest?.('a')) e.preventDefault(); });
  d.addEventListener('keydown', keys);
  new w.ResizeObserver(draw).observe(d.documentElement);
  startPicking(d, {
    busyTyping: (target) => typing?.el.contains(target),
    onPress: (target) => { if (typing && !typing.el.contains(target)) stopTyping(); },
    onPick: (anchor) => addSlip(anchor),
    onClick: () => {
      dropEmpty();
      if (isBlank() && canType()) startTyping(page().body);
    },
    onBox: drawBox,
  });
  watchChanges(d);
}

/** Shrink a PDF page that is wider than the window. */
function fit() {
  const d = page();
  const sheet = d?.adoptedStyleSheets?.[0];
  if (!sheet || doc?.kind !== 'pdf') return;
  const widest = Math.max(1, ...[...d.querySelectorAll('.page')].map((p) => p.offsetWidth));
  while (sheet.cssRules.length > 3) sheet.deleteRule(3);
  const z = Math.min(1, frame.clientWidth / (widest + 24));
  if (z < 1) sheet.insertRule(`@media screen{html{zoom:${z}}}`, 3);
}

async function openDoc(id) {
  await stopTyping();
  events?.close();
  say('');
  slips.forEach((s) => s.el.remove());
  slips = [];
  live = liveRid = null;
  doc = await get(`/${id}`);
  document.body.classList.toggle('pdf', doc.kind === 'pdf');
  if (doc.kind === 'pdf') settle ??= (await import('./pdf.js')).settle;
  history.replaceState(null, '', `#${id}`);
  await display(newest(), true);
  addSlip(null);
  hidePanel();
  events = new EventSource(`/api/docs/${id}/events`);
  events.onmessage = (m) => onEvent(JSON.parse(m.data));
  render();
}

async function display(n, reload = false) {
  const html = await (await call(`/${doc.id}/v/${n}`)).text();
  shown = n;
  source = html;
  if (reload) await loadFrame(`/doc/${doc.id}/frame?v=${n}`);
  else show(html);
  render();
}

function render() {
  document.title = doc ? `${doc.name} · Annotator` : 'Annotator';
  if (document.activeElement !== $('name')) $('name').textContent = doc.name;
  const old = shown !== newest();
  const num = $('number');
  num.textContent = shown;
  num.className = [shown > 99 ? 'three' : shown > 9 ? 'two' : '', old ? 'old' : ''].join(' ');
  $('restore').hidden = !old || live !== null;
  $('back').disabled = shown <= 1 || live !== null;
  $('forward').disabled = !old || live !== null;
  const whole = slips.find((s) => s.whole);
  if (whole) {
    const box = whole.el.querySelector('textarea');
    box.placeholder = isBlank() ? 'Say what to write, or click the page and type' : 'Change the whole document';
    grow(box);
  }
  if (panel === 'versions') showVersions();
  draw();
}

const isBlank = () => { const b = page()?.body; return b && !b.textContent.trim() && !b.querySelector('img,svg,table,hr'); };

// ---- Claude's changes, as they arrive ----
function onEvent(e) {
  if (e.type === 'hello') {
    const moved = e.doc.versions.length !== newest();
    doc = e.doc;
    onQueue(e.asks);
    if (e.live !== null && e.live !== undefined) { live = e.live; liveRid = e.rid; show(live); }
    else if (live !== null || moved) { live = liveRid = null; display(newest()); }
    render();
  } else if (e.type === 'queue') onQueue(e.asks);
  else if (e.type === 'begin') {
    if (typing) { stopTyping(); }
    live = e.html; liveRid = e.rid; watching = true;
    show(live); render();
  } else if (e.type === 'edit' && live !== null) {
    const html = live.slice(0, e.start) + e.text + live.slice(e.end);
    if (e.done) live = html;
    show(html);
  } else if (e.type === 'done') finished(e);
  else if (e.type === 'unchanged' || e.type === 'failed') {
    const s = slips.find((x) => x.rid === e.rid);
    if (e.rid === liveRid) { live = liveRid = null; show(source); }
    if (s) { release(s, e.stopped ? '' : e.note); if (e.type === 'failed' && !e.stopped) say(e.note); }
    render();
  }
}

const finished = guard(async (e) => {
  doc = e.doc;
  live = liveRid = null;
  const s = slips.find((x) => x.rid === e.rid);
  if (s?.whole) { release(s, ''); s.el.querySelector('textarea').value = ''; grow(s.el.querySelector('textarea')); } else if (s) remove(s);
  if (e.note) say(e.note);
  const n = newest();
  await display(n);
  // A PDF page may have had to make room. Keep that in the saved version.
  if (doc.kind === 'pdf' && shown === n) {
    const html = serialize(page());
    if (html !== source) { source = html; await call(`/${doc.id}/save`, 'POST', { html, amend: n }).catch(() => {}); }
  }
});

function onQueue(asks) {
  for (const a of asks) {
    let s = slips.find((x) => x.rid === a.rid);
    // A request from before this page was loaded.
    if (!s) { s = addSlip(undefined); s.rid = a.rid; s.el.querySelector('textarea').value = a.text; }
    lock(s, a.running);
  }
}

// Flash what changed, and keep it in view.
function watchChanges(d) {
  let seen = new Set(), pending = false;
  new MutationObserver((records) => {
    if (live === null || typing) return;
    for (const r of records) {
      if (r.type === 'attributes') continue;
      const added = [...r.addedNodes].filter((n) => n.nodeType === 1);
      const el = r.target.nodeType === 3 ? r.target.parentElement : r.target;
      // Text that changed inside an element counts as that element; a container only counts through what was added to it.
      (added.length ? added : [el]).forEach((x) => { if (x && !x.matches('.page, .bg') && (added.length || !x.querySelector('p,div,section,table,ul,ol,h1,h2,h3'))) seen.add(x); });
    }
    if (pending || !seen.size) return;
    pending = true;
    requestAnimationFrame(() => {
      const els = [...seen].filter((el) => el.isConnected && d.body.contains(el) && el !== d.body);
      seen = new Set(); pending = false;
      if (!els.length) return;
      els.slice(-12).forEach((el) => flash(el));
      const r = els.at(-1).getBoundingClientRect(), h = frame.clientHeight;
      if (watching && (r.bottom > h || r.top < 0)) frame.contentWindow.scrollBy({ top: r.bottom > h ? r.bottom - h * 0.75 : r.top - h * 0.25 });
    });
  }).observe(d.documentElement, { subtree: true, childList: true, characterData: true });
}

// ---- Notes in the margin ----
/** anchor: a picked part, null for the whole document, undefined when not known any more. */
function addSlip(anchor) {
  if (anchor) dropEmpty();
  const el = $('slip').content.firstElementChild.cloneNode(true);
  const s = { el, anchor, rid: null, whole: anchor === null };
  const box = el.querySelector('textarea');
  el.classList.toggle('whole', s.whole);
  box.placeholder = 'What should change?';
  box.setAttribute('aria-label', s.whole ? 'Change the whole document' : 'What should change here?');
  box.addEventListener('input', () => { grow(box); place(); });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(s); }
    if (e.key === 'Escape') { dictation.stop(); s.whole ? box.blur() : s.rid || remove(s); }
  });
  el.addEventListener('submit', (e) => { e.preventDefault(); submit(s); });
  el.querySelector('.dictate').addEventListener('click', () => dictate(s));
  el.querySelector('.drop').addEventListener('click', () => (s.rid ? call(`/${doc.id}/ask/${s.rid}`, 'DELETE').catch((e) => say(e.message)) : remove(s)));
  const over = el.querySelector('.type');
  over.hidden = !anchor || !anchor.block;
  over.addEventListener('click', () => {
    if (!canType()) return say('Claude is still working. You can type when it is done.');
    const { block } = s.anchor;
    remove(s);
    startTyping(block);
  });
  margin.append(el);
  slips.push(s);
  if (anchor || (s.whole && isBlank())) box.focus({ preventScroll: true });
  draw();
  return s;
}

const grow = (box) => { box.style.height = 'auto'; box.style.height = `${box.scrollHeight + 1}px`; };
function remove(s) { if (dictation.target === s) dictation.stop(); s.el.remove(); slips = slips.filter((x) => x !== s); draw(); }
function dropEmpty() { slips.filter((s) => !s.whole && !s.rid && !s.el.querySelector('textarea').value.trim()).forEach(remove); }

function lock(s, running) {
  s.el.classList.add('running');
  s.el.classList.toggle('live', running);
  const box = s.el.querySelector('textarea');
  box.readOnly = true;
  grow(box);
  const stop = s.el.querySelector('.drop');
  stop.textContent = running ? 'Stop' : 'Waiting. Cancel';
  stop.style.display = 'block';
  place();
}
function release(s, note) {
  s.rid = null;
  s.el.classList.remove('running', 'live');
  s.el.querySelector('textarea').readOnly = false;
  s.el.querySelector('.drop').textContent = 'Drop';
  s.el.querySelector('.drop').style.display = '';
  const said = s.el.querySelector('.said');
  said.textContent = note;
  said.hidden = !note;
  draw();
}

const submit = guard(async (s) => {
  const box = s.el.querySelector('textarea');
  if (dictation.target === s) await dictation.stop();
  const text = box.value.trim();
  if (!text || s.rid) return;
  await stopTyping();
  s.rid = crypto.randomUUID();
  s.el.querySelector('.said').hidden = true;
  try {
    const anchor = s.anchor ? describe(page(), s.anchor) : null;
    const image = s.anchor?.box ? await crop(page(), s.anchor) : undefined;
    lock(s, false);
    await call(`/${doc.id}/ask`, 'POST', { rid: s.rid, text, anchor, image, base: shown });
  } catch (e) { release(s, e.message); }
});

// ---- Drawing: highlights, and a pencil line from each to its note ----
let boxing = null;
function drawBox(rect) { boxing = rect; draw(); }

let queued = false;
function draw() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; place(); });
}

const NS = 'http://www.w3.org/2000/svg';
function shape(tag, attrs, cls) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.setAttribute('class', cls);
  return el;
}

const flashes = new Map();
function flash(target) {
  const r = target.getBoundingClientRect();
  flashes.get(target)?.remove();
  const f = frame.getBoundingClientRect();
  if (r.bottom < 0 || r.top > f.height || !r.width) return;
  const el = shape('rect', { x: f.left + r.left, y: f.top + Math.max(0, r.top), width: r.width, height: Math.min(r.height, f.height - r.top) }, 'fresh');
  el.addEventListener('animationend', () => { el.remove(); if (flashes.get(target) === el) flashes.delete(target); });
  flashes.set(target, el);
  ink.append(el);
}

function place() {
  ink.querySelectorAll(':scope > :not(.fresh)').forEach((n) => n.remove());
  if (!doc || !page()?.body) return;
  const f = frame.getBoundingClientRect(), m = margin.getBoundingClientRect();
  const beside = m.top < f.bottom - 10;
  const whole = slips.find((s) => s.whole);
  const floor = whole && beside ? whole.el.offsetTop - 12 : m.height;
  const cut = (r) => { const t = Math.max(r.top, 0), b = Math.min(r.bottom, f.height); return b > t ? { left: f.left + r.left, right: f.left + r.right, top: f.top + t, bottom: f.top + b } : null; };

  const rows = slips.filter((s) => !s.whole).map((s) => {
    const all = s.anchor ? rects(s.anchor) : [];
    return { s, all, seen: all.map(cut).filter(Boolean), y: all.length ? Math.min(...all.map((r) => r.top)) : 20 };
  }).sort((a, b) => a.y - b.y);

  let y = 14;
  if (beside) {
    for (const r of rows) { r.top = y = Math.max(y, Math.min(r.y, floor - r.s.el.offsetHeight)); y += r.s.el.offsetHeight + 22; }
    let limit = floor;
    for (const r of [...rows].reverse()) { r.top = Math.max(8, Math.min(r.top, limit - r.s.el.offsetHeight)); limit = r.top - 22; r.s.el.style.top = `${r.top}px`; }
  }
  for (const r of rows) {
    const wash = shape('g', {}, 'washes');
    ink.append(wash);
    for (const c of r.seen) wash.append(shape('rect', { x: c.left, y: c.top, width: c.right - c.left, height: c.bottom - c.top }, r.s.anchor.box ? 'box' : 'wash'));
    if (!beside) continue;
    const x = m.left + 20, t = m.top + r.top, b = t + r.s.el.offsetHeight;
    ink.append(shape('path', { d: `M${x + 5} ${t}H${x}V${b}H${x + 5}` }, 'bracket'));
    if (r.seen.length) {
      const right = Math.max(...r.seen.map((c) => c.right)), row = r.seen.find((c) => c.right === right);
      const mid = (row.top + row.bottom) / 2;
      ink.append(shape('path', { d: `M${Math.min(right + 3, f.right)} ${mid}H${f.right - 6}L${x} ${t + 10}` }, 'lead'));
    }
  }
  if (boxing) ink.append(shape('rect', { x: f.left + boxing.x, y: f.top + boxing.y, width: boxing.w, height: boxing.h }, 'box'));
}

// ---- Typing into the page ----
const canType = () => live === null && !slips.some((s) => s.rid);

function startTyping(el) {
  if (!canType() || !el?.isConnected) return;
  typing = { el, version: 0, saved: source };
  if (el.classList.contains('fixed')) unfix(el);
  el.setAttribute('contenteditable', 'true');
  el.focus();
  if (el.tagName === 'BODY') frame.contentWindow.getSelection().setPosition(el.querySelector('p') || el, 0);
  el.addEventListener('input', onType);
  el.addEventListener('paste', onPaste);
}
/** Let a PDF block wrap by itself once its words change. */
function unfix(el) {
  el.classList.remove('fixed');
  el.querySelectorAll('br').forEach((br) => br.replaceWith(' '));
  el.querySelectorAll('span').forEach((s) => { s.style.wordSpacing = ''; });
}
function onPaste(e) {
  e.preventDefault();
  page().execCommand('insertText', false, e.clipboardData.getData('text/plain'));
}
function onType() {
  clearTimeout(typing.timer);
  typing.dirty = true;
  typing.timer = setTimeout(saveTyping, 1200);
  if (doc.kind === 'pdf') settle?.(page());
  draw();
}
let saving = Promise.resolve();
function saveTyping() {
  const t = typing;
  if (!t?.dirty) return saving;
  clearTimeout(t.timer);
  t.dirty = false;
  const copy = page().documentElement.cloneNode(true);
  copy.querySelectorAll('[contenteditable]').forEach((n) => n.removeAttribute('contenteditable'));
  const html = `<!DOCTYPE html>\n${copy.outerHTML}`;
  source = html;
  // One sitting is one version, however often it is saved.
  saving = saving.then(guard(async () => {
    doc = await get(`/${doc.id}/save`, 'POST', { html, amend: t.version || undefined });
    t.version = shown = newest();
    render();
  }));
  return saving;
}
async function stopTyping() {
  if (!typing) return;
  const t = typing;
  const done = saveTyping();
  typing = null;
  t.el.removeAttribute('contenteditable');
  t.el.removeEventListener('input', onType);
  t.el.removeEventListener('paste', onPaste);
  t.el.blur();
  if (!t.version && source === t.saved) show(source);
  await done;
}

// ---- Dictation ----
const dictation = createDictation({
  onText: (s, text) => { const box = s.el.querySelector('textarea'); box.value = text; grow(box); draw(); },
  onState: (s, on) => { const b = s.el.querySelector('.dictate'); b.setAttribute('aria-pressed', on); b.textContent = on ? 'Listening. Stop' : 'Dictate'; },
  onError: say,
});
function dictate(s) {
  if (dictation.target === s) return dictation.stop();
  const box = s.el.querySelector('textarea');
  box.focus();
  dictation.start(s, box.value);
}

// ---- The left rail ----
let panel = '';
function hidePanel() { panel = ''; $('panel').hidden = true; }
const when = (iso) => { const d = new Date(iso); return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' }); };
function row(text, detail, current, go, bin) {
  const li = document.createElement('li'), b = document.createElement('button'), small = document.createElement('small');
  b.textContent = text; small.textContent = detail; b.append(small);
  b.classList.toggle('now', current);
  b.addEventListener('click', guard(go));
  li.append(b);
  if (bin) { const x = document.createElement('button'); x.className = 'bin'; x.textContent = 'Bin'; x.setAttribute('aria-label', `Move ${text} to the bin`); x.addEventListener('click', guard(bin)); li.append(x); }
  return li;
}
function showVersions() {
  panel = 'versions';
  $('panel').hidden = false;
  $('panel').replaceChildren(...[...doc.versions].reverse().map((v) => row(`${v.n}. ${v.label.length > 90 ? `${v.label.slice(0, 88)}…` : v.label}`, `${when(v.at)}, ${v.by === 'claude' ? 'Claude' : 'you'}`, v.n === shown, () => step(v.n))));
}
async function showDocs() {
  panel = 'docs';
  const all = await get('');
  $('panel').hidden = false;
  $('panel').replaceChildren(...all.map((d) => row(d.name, `${when(d.updated)}, version ${d.count}`, d.id === doc.id, () => openDoc(d.id), async () => {
    await call(`/${d.id}`, 'DELETE');
    say(`“${d.name}” is in the Trash folder inside your Annotator folder.`);
    if (d.id === doc.id) await openFirst();
    await showDocs();
  })));
}
async function step(n) {
  await stopTyping();
  if (live !== null) return say('Claude is still working. Look back when it is done.');
  if (n >= 1 && n <= newest()) await display(n);
}

async function newDoc() {
  await stopTyping();
  const made = await get('', 'POST', { name: 'Untitled', kind: 'html', html: BLANK, label: 'New document' });
  await openDoc(made.id);
}
async function openFirst() {
  const all = await get('');
  const id = location.hash.slice(1);
  if (all.length) await openDoc(all.some((d) => d.id === id) ? id : all[0].id);
  else await newDoc();
}

async function importFile(file) {
  if (!file) return;
  const name = file.name.replace(/\.(html?|pdf)$/i, '');
  const isPdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
  if (!isPdf && !/\.html?$/i.test(file.name) && file.type !== 'text/html') return say('Only HTML and PDF files can be imported.');
  say(`Importing ${file.name}…`, true);
  let made;
  if (isPdf) {
    const { pdfToHtml } = await import('./pdf.js');
    try { made = await pdfToHtml(await file.arrayBuffer(), name, (n, of) => say(`Importing ${file.name}, page ${n} of ${of}…`, true)); } catch (e) {
      throw new Error(e?.name === 'PasswordException' ? 'This PDF is locked with a password. Save an unlocked copy and import that.' : `This PDF could not be read. ${e?.message || ''}`);
    }
  } else made = liftData(await file.text());
  const saved = await get('', 'POST', { name, kind: isPdf ? 'pdf' : 'html', label: `Imported ${file.name}`, ...made });
  await openDoc(saved.id);
  say('');
}
/** Move files embedded in the html out of it, so Claude does not have to read them. */
function liftData(text) {
  const assets = [], seen = new Map();
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif', 'image/svg+xml': 'svg', 'font/woff': 'woff', 'font/woff2': 'woff2', 'application/font-woff2': 'woff2', 'font/ttf': 'ttf', 'font/otf': 'otf' };
  const html = serialize(parse(text)).replace(/data:([\w/+-]+)(?:;charset=[\w-]+)?;base64,([A-Za-z0-9+/=]{1000,})/g, (all, type, data) => {
    if (!ext[type]) return all;
    if (!seen.has(data)) { seen.set(data, `embedded-${assets.length + 1}.${ext[type]}`); assets.push({ name: seen.get(data), data }); }
    return `assets/${seen.get(data)}`;
  });
  return { html, assets };
}

async function exportAs(type) {
  await stopTyping();
  say(type === 'pdf' ? 'Making the PDF…' : '', true);
  const res = await call(`/${doc.id}/export/${type}?v=${shown}`);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(await res.blob());
  a.download = `${doc.name.replace(/[\\/:*?"<>|]+/g, ' ')}.${type}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  say(`Exported version ${shown} as ${type.toUpperCase()}.`);
}

$('new').onclick = guard(newDoc);
$('open').onclick = guard(() => (panel === 'docs' ? hidePanel() : showDocs()));
$('number').onclick = () => (panel === 'versions' ? hidePanel() : showVersions());
$('back').onclick = guard(() => step(shown - 1));
$('forward').onclick = guard(() => step(shown + 1));
$('restore').onclick = guard(async () => { doc = await get(`/${doc.id}/restore`, 'POST', { n: shown }); await display(newest()); say(`${doc.versions.at(-1).label}. Nothing was lost: later versions are still in the list.`); });
$('import').onclick = () => $('file').click();
$('file').onchange = guard(async (e) => { const f = e.target.files[0]; e.target.value = ''; await importFile(f); });
$('export').onclick = () => {
  if (panel === 'export') return hidePanel();
  panel = 'export';
  $('panel').hidden = false;
  $('panel').replaceChildren(...['pdf', 'html'].map((t) => row(t.toUpperCase(), `Version ${shown}`, false, async () => { hidePanel(); await exportAs(t); })));
};
$('name').onclick = () => {
  const el = $('name');
  if (el.isContentEditable) return;
  el.setAttribute('contenteditable', 'plaintext-only');
  el.focus();
  getSelection().selectAllChildren(el);
  el.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); el.blur(); } if (e.key === ' ') e.stopPropagation(); if (e.key === 'Escape') { el.textContent = doc.name; el.blur(); } };
  el.onblur = guard(async () => {
    el.removeAttribute('contenteditable'); el.onblur = el.onkeydown = null;
    const name = el.textContent.trim();
    if (name && name !== doc.name) doc = await get(`/${doc.id}`, 'PATCH', { name });
    render();
  });
};

function keys(e) {
  if (e.altKey && e.code === 'KeyD') {
    e.preventDefault();
    const s = slips.find((x) => x.el.contains(document.activeElement) && !x.rid) || slips.findLast((x) => !x.whole && !x.rid) || slips.find((x) => x.whole && !x.rid);
    if (s) dictate(s);
  }
  if (e.key === 'Escape' && typing) stopTyping();
}
document.addEventListener('keydown', keys);
margin.addEventListener('wheel', (e) => { if (!e.target.closest('textarea')) frame.contentWindow.scrollBy(e.deltaX, e.deltaY); }, { passive: true });
margin.addEventListener('pointerdown', () => stopTyping());
addEventListener('resize', () => { fit(); draw(); });
addEventListener('beforeunload', (e) => { if (typing?.dirty) { saveTyping(); e.preventDefault(); } });

// Files dropped anywhere are imported.
const dropping = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
addEventListener('dragover', (e) => { if (dropping(e)) { e.preventDefault(); $('stage').classList.add('drop'); frame.style.pointerEvents = 'none'; } });
const endDrop = () => { $('stage').classList.remove('drop'); frame.style.pointerEvents = ''; };
addEventListener('dragleave', (e) => { if (!e.relatedTarget) endDrop(); });
addEventListener('drop', guard(async (e) => { if (!dropping(e)) return; e.preventDefault(); endDrop(); await importFile(e.dataTransfer.files[0]); }));

guard(openFirst)();
fetch('/api/ready').then((r) => r.json()).then((r) => { if (!r.claude) say('Claude Code was not found on this computer. Install it and sign in before asking for changes.', true); });
