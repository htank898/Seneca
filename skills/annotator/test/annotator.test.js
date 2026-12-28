import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { parseAnswer, locate, insideMarkup, closeOpenTags } from '../lib/protocol.js';
import { askClaude, excerpt, anchorOffset } from '../lib/claude.js';

process.env.ANNOTATOR_CLAUDE = fileURLToPath(new URL('./fake-claude.js', import.meta.url));
process.env.FAKE_DELAY = '0';

test('parses finished and half-received answers', () => {
  const a = parseAnswer('@@FIND\n<p>a</p>\n@@REPLACE\n<p>b</p>\n@@END\n@@FIND\n<i>x</i>\n@@REPLACE\n@@END\n@@NOTE\nDone it.');
  assert.deepEqual(a.edits, [{ find: '<p>a</p>', replace: '<p>b</p>', done: true }, { find: '<i>x</i>', replace: '', done: true }]);
  assert.equal(a.note, 'Done it.');
  assert.deepEqual(parseAnswer('@@FIND\n<p>a').edits, []);
  assert.deepEqual(parseAnswer('@@FIND\na\n@@REPLACE\nhello\n@@EN').edits, [{ find: 'a', replace: 'hello', done: false }]);
  assert.equal(parseAnswer('Which one?').note, 'Which one?');
  const d = parseAnswer('@@DOCUMENT\n<html></html>\n@@END').edits[0];
  assert.deepEqual(d, { find: null, replace: '<html></html>', done: true });
});

test('finds the right place', () => {
  assert.deepEqual(locate('a <b>x</b> c', '<b>x</b>'), { start: 2, end: 10 });
  assert.equal(locate('x x', 'x'), null);
  assert.deepEqual(locate('x....x', 'x', 5), { start: 5, end: 6 });
  assert.deepEqual(locate('<p>one\n   two</p>', 'one two'), { start: 3, end: 13 });
  assert.equal(anchorOffset('<p>a</p><p>a</p>', { html: ['<p>a</p>'], nth: 1 }), 8);
});

test('half-received html is safe to show', () => {
  assert.equal(closeOpenTags('<ul><li>One</li><li>Tw'), '<ul><li>One</li><li>Tw</li></ul>');
  assert.equal(closeOpenTags('<p>a<br>b <a hre'), '<p>a<br>b </p>');
  assert.equal(closeOpenTags('fish &am'), 'fish ');
  assert.ok(insideMarkup('<p style="', 10));
  assert.ok(insideMarkup('<style>p{', 9));
  assert.ok(!insideMarkup('<style>p{}</style><p>', 21));
});

test('long documents are sent in part', () => {
  const html = '<p>word</p>'.repeat(60_000);
  assert.equal(excerpt(html, -1), null);
  const e = excerpt(html, 330_000);
  assert.ok(e.to - e.from < 210_000 && html[e.from] === '<' && html[e.to - 1] === '>');
});

const page = '<!DOCTYPE html>\n<html><body><p>one</p><p>two</p></body></html>';
const run = (text, anchor, extra) => askClaude({ html: page, kind: 'html', text, anchor, ...extra });
const two = { html: ['<p>two</p>'], quote: 'two', nth: 0 };

test('applies an edit, and streams it so that replaying gives the same html', async () => {
  let live = page, partials = 0;
  const r = await run('text: three and more words', two, { onEdit: (e) => { if (e.done) live = live.slice(0, e.start) + e.text + live.slice(e.end); else partials++; } });
  assert.equal(r.html, page.replace('two', 'three and more words'));
  assert.equal(live, r.html);
  assert.ok(partials > 0);
});
test('asks again when the place was not found', async () => {
  assert.match((await run('miss', two)).html, /<p>one<\/p><p>second try<\/p>/);
});
test('a question changes nothing', async () => {
  const r = await run('why', two);
  assert.equal(r.changed, false);
  assert.equal(r.note, 'Which figure do you mean?');
});
test('can be stopped', async () => {
  const c = new AbortController();
  const p = run('write long', null, { signal: c.signal });
  c.abort();
  await assert.rejects(p, { stopped: true });
});
