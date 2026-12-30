#!/usr/bin/env node
// Stands in for `claude -p` in tests: same input and output lines, scripted answers.
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DELAY = Number(process.env.FAKE_DELAY ?? 1);
let turn = 0;
function answer(content) {
  const text = typeof content === 'string' ? content : content.find((c) => c.type === 'text').text;
  if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ image: typeof content !== 'string', text })}\n`);
  const req = /<request>\n([\s\S]*?)\n<\/request>/.exec(text)?.[1] || '';
  const source = /Source of the part they highlighted:\n([\s\S]*?)\n(?:The attached|<\/highlight>)/.exec(text)?.[1];
  let m;
  if (turn++ && global.retry) return `@@FIND\n${global.retry}\n@@REPLACE\n<p>second try</p>\n@@END\n@@NOTE\nFixed on the second try.`;
  if ((m = /^text: (.*)$/s.exec(req))) return `@@FIND\n${source}\n@@REPLACE\n${source.replace(/ class="fixed"/, '').replace(/>[\s\S]*<\//, () => `>${m[1]}</`)}\n@@END\n@@NOTE\nRewrote it.`;
  if ((m = /^write (.*)$/s.exec(req))) return `@@DOCUMENT\n<!DOCTYPE html>\n<html><head><style>body{font:18px Georgia;margin:3rem}</style></head><body><h1>${m[1]}</h1><p>First paragraph of a new document.</p><ul><li>One</li><li>Two</li></ul></body></html>\n@@END\n@@NOTE\nWrote it.`;
  if (/^miss/.test(req)) { global.retry = source; return '@@FIND\nnot in there\n@@REPLACE\nx\n@@END\n@@NOTE\nDone.'; }
  if (/^why/.test(req)) return '@@NOTE\nWhich figure do you mean?';
  return '@@NOTE\nNo scripted answer.';
}
for await (const line of createInterface({ input: process.stdin })) {
  const text = answer(JSON.parse(line).message.content);
  for (let i = 0; i < text.length; i += 7) { out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: text.slice(i, i + 7) } } }); if (DELAY) await sleep(DELAY); }
  out({ type: 'result', subtype: 'success', is_error: false, result: text });
}
