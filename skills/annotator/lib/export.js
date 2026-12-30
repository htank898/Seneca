// Turning a stored version into one file to hand over.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { dir, ASSET } from './store.js';

export const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', css: 'text/css', pdf: 'application/pdf', bin: 'application/octet-stream' };

/** One html file that needs nothing beside it. */
export async function singleFile(id, html) {
  const names = new Set([...html.matchAll(/\bassets\/([\w.-]+)/g)].map((m) => m[1]).filter((n) => ASSET.test(n)));
  for (const name of names) {
    const data = await readFile(join(dir(id), 'assets', name)).catch(() => null);
    if (data) html = html.replaceAll(`assets/${name}`, `data:${TYPES[name.split('.').pop()]};base64,${data.toString('base64')}`);
  }
  return html;
}

export function findBrowser() {
  if (process.env.ANNOTATOR_CHROME) return process.env.ANNOTATOR_CHROME;
  const mac = ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser', 'Arc'].flatMap((a) => ['/Applications', join(homedir(), 'Applications')].map((d) => `${d}/${a}.app/Contents/MacOS/${a}`));
  const linux = ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'].map((b) => `/usr/bin/${b}`);
  const win = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean).flatMap((d) => [`${d}\\Google\\Chrome\\Application\\chrome.exe`, `${d}\\Microsoft\\Edge\\Application\\msedge.exe`]);
  return [...mac, ...linux, ...win].find((p) => existsSync(p)) || null;
}

/** Print a page to PDF with an installed Chrome-family browser. Null when there is none. */
export async function toPdf(url) {
  const bin = findBrowser();
  if (!bin) return null;
  const work = await mkdtemp(join(tmpdir(), 'annotator-pdf-'));
  const out = join(work, 'out.pdf');
  try {
    const err = await new Promise((resolve, reject) => {
      const p = spawn(bin, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${join(work, 'profile')}`, '--no-pdf-header-footer', '--virtual-time-budget=5000', `--print-to-pdf=${out}`, url]);
      let log = '';
      p.stderr.on('data', (c) => { log = (log + c).slice(-2000); });
      const t = setTimeout(() => p.kill('SIGKILL'), 60_000);
      p.on('error', reject);
      p.on('close', () => { clearTimeout(t); resolve(log); });
    });
    return await readFile(out).catch(() => { throw new Error(`The PDF could not be made. ${err.slice(-300)}`); });
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}
