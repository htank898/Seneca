#!/usr/bin/env node
// Annotator: a local web app. Listens on this computer only.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as store from './lib/store.js';
import { askClaude, findClaude } from './lib/claude.js';
import { singleFile, toPdf, TYPES } from './lib/export.js';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), 'public');
const PORT = Number(process.env.PORT || 4177);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
// Documents come from anywhere, so nothing in them may run.
const DOC_CSP = "sandbox allow-same-origin; script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'";

const fail = (status, message) => Object.assign(new Error(message), { status });

// ---- Live state for each open document: who is watching, and the queue of requests ----
const rooms = new Map();
function room(id) {
  if (!rooms.has(id)) rooms.set(id, { clients: new Set(), queue: [], running: null, live: null });
  return rooms.get(id);
}
const send = (res, event) => res.write(`data: ${JSON.stringify(event)}\n\n`);
const broadcast = (id, event) => room(id).clients.forEach((c) => send(c, event));
const asks = (r) => [r.running, ...r.queue].filter(Boolean).map(({ rid, text }) => ({ rid, text, running: r.running?.rid === rid }));
const announce = (id) => broadcast(id, { type: 'queue', asks: asks(room(id)) });

async function work(id) {
  const r = room(id);
  if (r.running || !r.queue.length) return;
  const job = (r.running = r.queue.shift());
  try {
    const doc = await store.read(id);
    const newest = doc.versions.length;
    const from = job.base && job.base !== job.newest ? job.base : newest;
    const html = await store.html(id, from);
    r.live = html;
    announce(id);
    broadcast(id, { type: 'begin', rid: job.rid, html });
    // The whole page is re-parsed in the browser on every update, so long pages update less often.
    const every = Math.min(400, 50 + html.length / 2000);
    let last = 0;
    const result = await askClaude({
      html, kind: doc.kind, text: job.text, anchor: job.anchor, image: job.image, signal: job.abort.signal,
      earlier: doc.versions.slice(0, from).filter((v) => v.by === 'claude').slice(-5).map((v) => v.label),
      onEdit: (e) => {
        if (e.done) r.live = r.live.slice(0, e.start) + e.text + r.live.slice(e.end);
        else if (Date.now() - last < every) return;
        last = Date.now();
        broadcast(id, { type: 'edit', rid: job.rid, ...e });
      },
    });
    if (result.changed) {
      const updated = await store.addVersion(id, result.html, { label: job.text, by: 'claude', note: result.note });
      broadcast(id, { type: 'done', rid: job.rid, note: result.note, doc: updated });
    } else broadcast(id, { type: 'unchanged', rid: job.rid, note: result.note || 'Claude made no change.' });
  } catch (e) {
    broadcast(id, { type: 'failed', rid: job.rid, note: e.message, stopped: !!e.stopped });
  } finally {
    r.running = null;
    r.live = null;
    announce(id);
    work(id);
  }
}

// ---- HTTP ----
async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    if ((size += c.length) > 300e6) throw fail(413, 'That file is too large.');
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw fail(400, 'Bad request.'); }
}
const json = (res, data) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };

async function api(req, res, url) {
  const [, , , id, action, arg] = url.pathname.split('/');
  const m = req.method;
  if (!id) {
    if (m === 'GET') return json(res, await store.list());
    if (m === 'POST') {
      const b = await body(req);
      if (typeof b.html !== 'string') throw fail(400, 'No document.');
      return json(res, await store.create({ ...b, by: 'you' }));
    }
  }
  const doc = await store.read(id);
  const r = room(id);
  if (!action) {
    if (m === 'GET') return json(res, doc);
    if (m === 'PATCH') return json(res, await store.renameDoc(id, (await body(req)).name));
    if (m === 'DELETE') {
      if (r.running) throw fail(409, 'Claude is still working on this document.');
      await store.trash(id);
      return json(res, {});
    }
  }
  if (action === 'events' && m === 'GET') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    send(res, { type: 'hello', doc, asks: asks(r), live: r.live, rid: r.running?.rid });
    r.clients.add(res);
    const beat = setInterval(() => res.write(':\n\n'), 25_000);
    req.on('close', () => { clearInterval(beat); r.clients.delete(res); });
    return;
  }
  if (action === 'v' && m === 'GET') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    return res.end(await store.html(id, version(doc, arg)));
  }
  if (action === 'save' && m === 'POST') {
    const b = await body(req);
    if (typeof b.html !== 'string') throw fail(400, 'No document.');
    if (b.amend) return json(res, await store.amend(id, b.amend, b.html));
    if (r.running) throw fail(409, 'Claude is still working on this document.');
    return json(res, await store.addVersion(id, b.html, { label: 'Typed by hand', by: 'you' }));
  }
  if (action === 'restore' && m === 'POST') {
    if (r.running) throw fail(409, 'Claude is still working on this document.');
    const n = version(doc, (await body(req)).n);
    return json(res, await store.addVersion(id, await store.html(id, n), { label: `Restored version ${n}`, by: 'you' }));
  }
  if (action === 'ask' && m === 'POST') {
    const b = await body(req);
    const text = String(b.text || '').trim();
    if (!text) throw fail(400, 'Say what to change.');
    const rid = /^[\w-]{8,40}$/.test(b.rid) ? b.rid : randomUUID();
    r.queue.push({ rid, text, anchor: b.anchor || null, image: b.image, base: b.base && version(doc, b.base), newest: doc.versions.length, abort: new AbortController() });
    json(res, { rid });
    announce(id);
    return work(id);
  }
  if (action === 'ask' && m === 'DELETE') {
    if (r.running?.rid === arg) r.running.abort.abort();
    else if (r.queue.some((j) => j.rid === arg)) {
      r.queue = r.queue.filter((j) => j.rid !== arg);
      broadcast(id, { type: 'failed', rid: arg, note: 'Stopped.', stopped: true });
      announce(id);
    }
    return json(res, {});
  }
  if (action === 'export' && m === 'GET') {
    const n = version(doc, url.searchParams.get('v'));
    const name = doc.name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').trim() || 'document';
    let data;
    if (arg === 'html') data = Buffer.from(await singleFile(id, await store.html(id, n)));
    else if (arg === 'pdf') {
      data = await toPdf(`http://127.0.0.1:${PORT}/doc/${id}/frame?v=${n}`);
      if (!data) throw fail(501, 'Making a PDF needs Chrome, Edge or Brave on this computer.');
    } else throw fail(404, 'Not found.');
    res.writeHead(200, { 'content-type': arg === 'pdf' ? 'application/pdf' : 'text/html; charset=utf-8', 'content-security-policy': DOC_CSP, 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${name}.${arg}`)}` });
    return res.end(data);
  }
  throw fail(404, 'Not found.');
}

function version(doc, n) {
  n = Number(n) || doc.versions.length;
  if (!Number.isInteger(n) || n < 1 || n > doc.versions.length) throw fail(404, 'No such version.');
  return n;
}

async function handle(req, res) {
  // Other websites must not be able to reach this server through the browser.
  const host = req.headers.host || '';
  if (host !== `localhost:${PORT}` && host !== `127.0.0.1:${PORT}`) throw fail(403, 'Forbidden.');
  const origin = req.headers.origin;
  if (origin && origin !== `http://${host}`) throw fail(403, 'Forbidden.');
  if (!['GET', 'HEAD'].includes(req.method) && !origin) throw fail(403, 'Forbidden.');
  if (req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-mode'] !== 'navigate') throw fail(403, 'Forbidden.');

  const url = new URL(req.url, `http://${host}`);
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('cache-control', 'no-cache');
  if (url.pathname.startsWith('/api/docs')) return api(req, res, url);
  if (url.pathname === '/api/ready') return json(res, { claude: !!findClaude() });

  const doc = /^\/doc\/([^/]+)\/(frame|assets\/([^/]+))$/.exec(url.pathname);
  if (doc) {
    res.setHeader('content-security-policy', DOC_CSP);
    if (doc[2] === 'frame') {
      const d = await store.read(doc[1]);
      const html = await store.html(doc[1], version(d, url.searchParams.get('v')));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(html);
    }
    if (!store.ASSET.test(doc[3])) throw fail(404, 'Not found.');
    const data = await readFile(join(store.dir(doc[1]), 'assets', doc[3])).catch(() => { throw fail(404, 'Not found.'); });
    res.writeHead(200, { 'content-type': TYPES[doc[3].split('.').pop()], 'cache-control': 'max-age=31536000, immutable' });
    return res.end(data);
  }

  const path = normalize(join(PUBLIC, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
  if (!path.startsWith(PUBLIC)) throw fail(404, 'Not found.');
  const data = await readFile(path).catch(() => { throw fail(404, 'Not found.'); });
  res.writeHead(200, { 'content-type': MIME[extname(path)] || 'application/octet-stream' });
  res.end(data);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (!e.status) console.error(e);
    if (res.headersSent) return res.end();
    res.writeHead(e.status || 500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: e.message }));
  });
});

const open = () => {
  if (process.env.ANNOTATOR_NO_OPEN) return;
  const address = `http://localhost:${PORT}`;
  const [cmd, args] = process.platform === 'darwin' ? ['open', [address]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', address]] : ['xdg-open', [address]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
};
server.on('error', (e) => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.log(`Port ${PORT} is in use, most likely by an Annotator that is already open. Set PORT to use another.`);
  open();
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Annotator is running at http://localhost:${PORT}\nDocuments are kept in ${store.ROOT}\nClose this window to stop it.`);
  if (!findClaude()) console.log('\nClaude Code was not found. Install it and sign in before asking for changes.');
  open();
});
