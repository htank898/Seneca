#!/usr/bin/env node
// Turn a source page that uses HIC into one self-contained file:
//   - puts the runtime (templates/hic.js) in the page, or refreshes the copy already there
//   - inlines local images and fonts. Chrome leaves file:// images out of canvas snapshots without an
//     error, so an <img src="logo.png"> would vanish both in our renders and for whoever opens the file.
//
//   node prepare.mjs page.src.html [--out page.html]
// The output defaults to the input name without ".src". Edit the .src.html, never the output.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, SKILL_DIR } from "./_browser.mjs";

const args = parseArgs(process.argv.slice(2));
const input = args._[0] && resolve(args._[0]);
if (!input || !existsSync(input)) {
  console.error("usage: prepare.mjs <page.src.html> [--out page.html]");
  process.exit(1);
}
const out = resolve(args.out && args.out !== true ? args.out : input.replace(/\.src(\.html?)$/i, "$1"));
if (out === input) {
  console.error("name the source page.src.html, or pass --out, so the source isn't overwritten");
  process.exit(1);
}

const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
  ".avif": "image/avif", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf" };
const missing = [], remote = [];
let inlined = 0, bytes = 0;
function dataUri(ref) {
  const url = ref.trim().replace(/&amp;/g, "&");
  if (!url || /^(data:|blob:|#)/i.test(url)) return null;
  if (/^(https?:)?\/\//i.test(url)) { if (MIME[extname(url.split(/[?#]/)[0]).toLowerCase()]?.startsWith("image/")) remote.push(url); return null; }
  const path = url.split(/[?#]/)[0];
  const mime = MIME[extname(path).toLowerCase()];
  if (!mime) return null;
  const file = /^file:/i.test(url) ? fileURLToPath(url) : resolve(dirname(input), decodeURIComponent(path));
  if (!existsSync(file)) { missing.push(url); return null; }
  const buf = readFileSync(file);
  inlined++; bytes += buf.length;
  return `data:${mime};base64,${buf.toString("base64")}`;
}

let html = readFileSync(input, "utf8");
// Only markup and CSS are rewritten. Script bodies are left alone.
html = html.split(/(<script\b[\s\S]*?<\/script>)/i).map((part) => /^<script\b/i.test(part) ? part : part
  .replace(/(<(?:img|image|source|video)\b[^>]*?\s(?:src|href|xlink:href|poster)\s*=\s*)(["'])(.*?)\2/gi, (m, a, q, u) => { const d = dataUri(u); return d ? a + q + d + q : m; })
  .replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (m, q, u) => { const d = dataUri(u); return d ? `url(${d})` : m; })).join("");

const runtime = `<script id="hic-runtime">\n${readFileSync(join(SKILL_DIR, "templates", "hic.js"), "utf8")}</script>`;
const had = /<script\b[^>]*(?:id=["']hic-runtime["']|src=["'][^"']*hic\.js["'])[^>]*>[\s\S]*?<\/script>/i;
if (had.test(html)) html = html.replace(had, () => runtime);
else if (/<\/head>/i.test(html)) html = html.replace(/<\/head>/i, () => runtime + "\n</head>");
else html = runtime + "\n" + html;
writeFileSync(out, html);

console.log(`page: ${out} (${(Buffer.byteLength(html) / 1024).toFixed(0)} KB, ${inlined} files inlined, ${(bytes / 1024).toFixed(0)} KB)`);
if (remote.length) console.warn(`warning: remote images will be missing from the canvas; download them next to the page: ${[...new Set(remote)].join(", ")}`);
if (/srcset\s*=/i.test(html.replace(/<script\b[\s\S]*?<\/script>/gi, ""))) console.warn("warning: srcset is not inlined; use a plain src");
if (missing.length) { console.error(`error: files not found: ${[...new Set(missing)].join(", ")}`); process.exit(1); }
