// Documents on disk. One folder each: doc.json, assets/, and every version as its own html file.
// Versions are never deleted: restoring an old one adds a copy on top.
import { mkdir, readFile, writeFile, rename, readdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const ROOT = process.env.ANNOTATOR_HOME || join(homedir(), 'Annotator');
const ID = /^[a-z0-9]{12}$/;
export const ASSET = /^[\w-]+\.(png|jpe?g|gif|webp|avif|svg|woff2?|ttf|otf|css|pdf|bin)$/;

export function dir(id) {
  if (!ID.test(id)) throw Object.assign(new Error('No such document.'), { status: 404 });
  return join(ROOT, id);
}
const file = (id, n) => join(dir(id), 'versions', `${String(n).padStart(4, '0')}.html`);

async function put(path, data) {
  const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, path);
}

export async function read(id) {
  try {
    return JSON.parse(await readFile(join(dir(id), 'doc.json'), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') throw Object.assign(new Error('No such document.'), { status: 404 });
    throw e;
  }
}
const write = (doc) => put(join(dir(doc.id), 'doc.json'), JSON.stringify(doc, null, 2));

export async function list() {
  await mkdir(ROOT, { recursive: true });
  const docs = await Promise.all((await readdir(ROOT)).filter((d) => ID.test(d)).map((d) => read(d).catch(() => null)));
  return docs.filter(Boolean)
    .map(({ id, name, kind, updated, versions }) => ({ id, name, kind, updated, count: versions.length }))
    .sort((a, b) => b.updated.localeCompare(a.updated));
}

export async function create({ name, kind, html, assets = [], label, by }) {
  const id = randomBytes(6).toString('hex');
  await mkdir(join(dir(id), 'versions'), { recursive: true });
  await mkdir(join(dir(id), 'assets'), { recursive: true });
  for (const a of assets) {
    if (!ASSET.test(a.name)) throw Object.assign(new Error(`Unsupported file in document: ${a.name}`), { status: 400 });
    await writeFile(join(dir(id), 'assets', a.name), Buffer.from(a.data, 'base64'));
  }
  const now = new Date().toISOString();
  const doc = { id, name: name || 'Untitled', kind: kind === 'pdf' ? 'pdf' : 'html', created: now, updated: now, versions: [] };
  await write(doc);
  return addVersion(id, html, { label, by });
}

export const html = (id, n) => readFile(file(id, n), 'utf8');

export async function addVersion(id, content, { label, by, note }) {
  const doc = await read(id);
  const n = doc.versions.length + 1;
  await put(file(id, n), content);
  doc.updated = new Date().toISOString();
  doc.versions.push({ n, at: doc.updated, by, label, ...(note ? { note } : {}) });
  if (/^Untitled/.test(doc.name)) {
    const heading = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(content)?.[1].replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    if (heading) doc.name = heading.slice(0, 80);
  }
  await write(doc);
  return doc;
}

/** Overwrite the newest version, for typing that is saved as it goes. */
export async function amend(id, n, content) {
  const doc = await read(id);
  if (n !== doc.versions.length) throw Object.assign(new Error('That version is no longer the newest.'), { status: 409 });
  await put(file(id, n), content);
  return doc;
}

export async function renameDoc(id, name) {
  const doc = await read(id);
  doc.name = String(name).trim().slice(0, 120) || doc.name;
  await write(doc);
  return doc;
}

export async function trash(id) {
  await mkdir(join(ROOT, 'Trash'), { recursive: true });
  await rename(dir(id), join(ROOT, 'Trash', id));
}
