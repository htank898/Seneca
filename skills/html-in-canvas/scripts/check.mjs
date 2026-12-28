#!/usr/bin/env node
// Check a page that uses HIC, the way both kinds of visitor will get it.
//
//   node check.mjs                     does the browser Seneca renders with support HTML in Canvas?
//   node check.mjs page.html [--at 0.5[,0.8]] [--width 1080] [--height 1080] [--scale 1]
//
// With a page it writes page.canvas.png (Chrome/Edge 157+) and page.fallback.png (every other browser),
// one pair per --at time when the page has renderFrame(t), and fails on: script errors, a mount that draws
// nothing, images the canvas will drop, buttons or links that can't be clicked where they are drawn, and names from the 2026 origin trial that Chrome has since removed.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { launch, parseArgs, fileUrl } from "./_browser.mjs";

const args = parseArgs(process.argv.slice(2));
const browser = await launch();
const probe = await browser.newPage();
const ok = await probe.evaluate(() => {
  const c = document.createElement("canvas"); c.setAttribute("content", "drawable");
  return { api: c.content === "drawable" && "texElementSubImage2D" in WebGL2RenderingContext.prototype, webgl: !!c.getContext("webgl2") };
});
await probe.close();
console.log(`browser: Chromium ${browser.version()}, HTML in Canvas ${ok.api ? "yes" : "NO (needs 157+: run npx playwright install chromium in this skill folder, or update Chrome)"}, WebGL2 ${ok.webgl ? "yes" : "NO"}`);
if (!args._[0] || !ok.api || !ok.webgl) { await browser.close(); process.exit(ok.api && ok.webgl ? 0 : 1); }

const input = resolve(args._[0]);
if (!existsSync(input)) { console.error(`not found: ${input}`); await browser.close(); process.exit(1); }
const stem = input.replace(/\.html?$/i, "");
const problems = [];
const source = readFileSync(input, "utf8").replace(/<script id="hic-runtime">[\s\S]*?<\/script>/i, "");
for (const [old, now] of [["layoutsubtree", 'content="drawable"'], ["texElementImage2D", "texElementSubImage2D"], ["copyElementImageToTexture", "drawElementImageToTexture"]]) {
  if (source.includes(old)) problems.push(`uses ${old}, which Chrome removed; use ${now}`);
}

const times = args.at === undefined ? [null] : String(args.at).split(",").map(Number);
for (const mode of ["canvas", "fallback"]) {
  const context = await browser.newContext({ deviceScaleFactor: +(args.scale || 1) });
  const page = await context.newPage();
  const say = (m) => problems.push(`${mode}: ${m}`);
  page.on("pageerror", (e) => say(e.message));
  page.on("console", (m) => { if (m.text().startsWith("[hic]")) say(m.text().slice(6)); });
  await page.addInitScript((off) => { window.__CAPTURE__ = true; if (off) window.HIC_OFF = true; }, mode === "fallback");
  await page.setViewportSize({ width: +(args.width || 1080), height: +(args.height || 1080) });
  await page.goto(fileUrl(input));
  await page.evaluate(() => document.fonts.ready);
  const size = await page.evaluate(() => { const m = window.MOTION || window.VIDEO; return m && m.width && { width: m.width, height: m.height }; });
  if (size) await page.setViewportSize(size);
  for (const t of times) {
    if (t !== null) await page.evaluate((x) => window.renderFrame && window.renderFrame(x), t);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const file = `${stem}.${mode}${t === null ? "" : `.${t}`}.png`;
    await page.screenshot({ path: file });
    console.log(`${mode}: ${file}`);
    const at = t === null ? "" : ` at ${t}`;
    const found = await page.evaluate((isCanvas) => {
      const bad = [];
      const mounts = window.HIC ? [...window.HIC.mounts] : [];
      if (!window.HIC) bad.push("the page has no HIC runtime (run prepare.mjs)");
      const name = (e) => e.localName + (e.id ? "#" + e.id : e.textContent.trim() ? ` "${e.textContent.trim().slice(0, 24)}"` : "");
      for (const m of mounts) {
        if (isCanvas) {
          // Shrink the canvas and look for any pixel at all.
          const c = document.createElement("canvas"); c.width = c.height = 64;
          const x = c.getContext("2d"); x.drawImage(m.canvas, 0, 0, 64, 64);
          if (!x.getImageData(0, 0, 64, 64).data.some((v, i) => i % 4 === 3 && v > 0)) bad.push("a mount drew nothing; was render() called?");
        }
        for (const layer of m.layers) {
          for (const e of [layer, ...layer.querySelectorAll("*")].filter((n) => n.matches("a[href],button,input,select,textarea,summary,[tabindex]"))) {
            const b = e.getBoundingClientRect(), cs = getComputedStyle(e);
            if (!b.width || cs.visibility === "hidden" || cs.pointerEvents === "none" || e.disabled) continue;
            const px = b.x + b.width / 2, py = b.y + b.height / 2;
            if (px < 0 || py < 0 || px > innerWidth || py > innerHeight) { bad.push(`${name(e)} is off screen`); continue; }
            const hit = document.elementFromPoint(px, py);
            if (!hit || !(e.contains(hit) || hit.closest("label")?.contains(e))) bad.push(`${name(e)} can't be clicked where it is drawn (${hit ? name(hit) : "nothing"} is on top)`);
          }
        }
      }
      return { bad, mounts: mounts.length };
    }, mode === "canvas");
    found.bad.forEach((b) => say(b + at));
    if (!found.mounts) console.log(`${mode}: no mount is live${at} (fine for a deck between transitions)`);
  }
  await context.close();
}
await browser.close();

const unique = [...new Set(problems)];
if (unique.length) { console.error(`\n${unique.length} problem${unique.length > 1 ? "s" : ""}:\n` + unique.map((p) => "  - " + p).join("\n")); process.exit(1); }
console.log("checks passed. Now look at both images: effects can hide type, and the fallback must still make sense.");
