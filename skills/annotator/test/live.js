// Checks the real Claude Code on this computer: `node test/live.js`. Makes four small requests.
import { spawnSync } from 'node:child_process';
import { askClaude, findClaude } from '../lib/claude.js';
import { findBrowser, toPdf } from '../lib/export.js';

console.log('node', process.version, '| claude', findClaude(), findClaude() && spawnSync(findClaude(), ['--version'], { encoding: 'utf8' }).stdout.trim());
const html = '<!DOCTYPE html>\n<html lang="en"><head><title>Memo</title><style>p{color:#222}</style></head><body><h1>Harbor memo</h1><p>The office handled 164 vessels in April.</p><p>The crew will repaint the rail, which is the thing that they are going to be doing before the start of the season.</p><p>The office handled 164 vessels in April.</p></body></html>';
const pdf = html.replace(/<body>[\s\S]*<\/body>/, '<body>\n<section class="page s1" data-page="1">\n<p class="fixed" data-h="36" style="left:72px;top:100px;width:400px;font:15px/18px Georgia">The crew will repaint the rail<br>before the start of the season.</p>\n<p class="fixed" data-h="18" style="left:72px;top:150px;width:400px;font:15px/18px Georgia">Costs are not known yet.</p>\n</section>\n</body>');
const crew = /<p>The crew[\s\S]*?<\/p>/.exec(html)[0], line = /<p class="fixed" data-h="36"[\s\S]*?<\/p>/.exec(pdf)[0];
const runs = [
  ['shorten a paragraph', { html, kind: 'html', text: 'make this shorter', anchor: { html: [crew], quote: crew.replace(/<[^>]+>/g, ''), nth: 0 } }, (r) => !r.html.includes('the thing that they are') && r.html.split('164 vessels').length === 3],
  ['second of two identical paragraphs', { html, kind: 'html', text: 'change April to May here', anchor: { html: ['<p>The office handled 164 vessels in April.</p>'], quote: 'April', path: 'html > body > p (3 of 3)', nth: 1 } }, (r) => r.html.indexOf('April') !== -1 && r.html.indexOf('April') < r.html.indexOf('May')],
  ['pdf paragraph', { html: pdf, kind: 'pdf', text: 'add that two painters will do the work', anchor: { html: [line], quote: 'The crew will repaint the rail before the start of the season.', nth: 0 } }, (r) => /two painters/i.test(r.html) && r.html.includes('data-h="36"')],
  ['new document', { html: '<!DOCTYPE html><html><body><p><br></p></body></html>', kind: 'html', text: 'write a three line note thanking the pier crew', anchor: null }, (r) => /crew/i.test(r.html)],
];
await Promise.all(runs.map(async ([name, ask, check]) => {
  const t = Date.now(); let first = 0, updates = 0;
  try {
    const r = await askClaude({ ...ask, onEdit: () => { first ||= Date.now() - t; updates++; } });
    console.log(check(r) ? 'PASS' : 'FAIL', name, `| first change ${first} ms, finished ${Date.now() - t} ms, ${updates} updates | ${r.note}`);
    if (!check(r)) console.log(r.html);
  } catch (e) { console.log('FAIL', name, '|', e.message); }
}));
console.log('browser for PDF export:', findBrowser());
try { const b = await toPdf('data:text/html,<h1>hello</h1>'); console.log(b?.subarray(0, 4).toString() === '%PDF' ? 'PASS' : 'FAIL', 'pdf export', b?.length); } catch (e) { console.log('FAIL pdf export', e.message); }
