/**
 * Card parsing.
 *
 * The fixture below is a VERBATIM live capture: on 2026-08-04 the configured
 * local model emitted its TITLE as markdown bold inside the body, the regex
 * (anchored `^TITLE:`) missed it, and a perfectly good answer was stored as
 * `Untitled` with an empty summary. The same model followed the format
 * correctly on the previous run, so it is intermittent -- which is exactly why
 * the parser, not the prompt, is the load-bearing fix.
 *
 * The parser is pure and exported so these run without a session, whose
 * constructor writes to disk.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCardResponse, LIVE_ASSIST_NOOP } from '../scripts/dashboard/server/lib/live-assist-session.js';

// --- the format as documented ---------------------------------------------

test('the plain documented format still parses exactly as before', () => {
  const r = parseCardResponse('TITLE: A thing\nSUMMARY: It happened\nCONTENT:\nThe body.');
  assert.deepEqual(r, { noop: false, title: 'A thing', summary: 'It happened', content: 'The body.' });
});

// --- tolerance -------------------------------------------------------------

test('the live failure: markdown-bold markers mid-body', () => {
  const captured = [
    'Here is what I found.',
    '',
    '**TITLE: AliBot Trading Terminal - ENQU26 Futures Dashboard**',
    '**SUMMARY: Four charts, no errors visible.**',
    'CONTENT:',
    'The dashboard shows four panels.',
  ].join('\n');
  const r = parseCardResponse(captured);
  assert.equal(r.title, 'AliBot Trading Terminal - ENQU26 Futures Dashboard');
  assert.equal(r.summary, 'Four charts, no errors visible.');
  assert.match(r.content, /four panels/);
});

test('heading and quote decoration, and leading whitespace', () => {
  assert.equal(parseCardResponse('## TITLE: Headed\nCONTENT:\nx').title, 'Headed');
  assert.equal(parseCardResponse('   TITLE: Indented\nCONTENT:\nx').title, 'Indented');
  assert.equal(parseCardResponse('> TITLE: Quoted\nCONTENT:\nx').title, 'Quoted');
  assert.equal(parseCardResponse('__TITLE: Underscored__\nCONTENT:\nx').title, 'Underscored');
});

test('a leading think block is stripped before anything else', () => {
  // Verified 2026-08-04 that <think> does NOT reach text_delta on the
  // openai-fixed path -- the extension filters it. This is kept because the
  // parser is shared across providers and reasoning models are now the norm.
  const r = parseCardResponse('<think>I should look at the charts.</think>\nTITLE: Real\nCONTENT:\nbody');
  assert.equal(r.title, 'Real');
  assert.doesNotMatch(r.content, /should look/);
});

// --- what it must still refuse --------------------------------------------

test('lowercase markers are NOT promoted to metadata', () => {
  // At LINE START, which is the only place the regex looks -- so this is the
  // case case-sensitivity actually decides. A screen full of lowercase
  // `key: value` lines must not rename the card describing it. The earlier
  // version put `title:` mid-sentence, where the anchor rejects it regardless,
  // and so passed even with matching made case-insensitive.
  const r = parseCardResponse('title: some field on their screen\nsummary: another one');
  assert.equal(r.title, 'Untitled');
  assert.equal(r.summary, '');
  assert.match(r.content, /some field on their screen/);
});

test('markers inside a fenced code block are not markers', () => {
  // The fenced marker comes FIRST on purpose. With a real marker ahead of it
  // the regex finds the right one anyway and the test proves nothing about
  // masking -- which is exactly how the first version of this test passed while
  // masking was disabled.
  const r = parseCardResponse([
    'Here is what their terminal shows:',
    '```',
    'TITLE: this is on their screen, not mine',
    '```',
    'TITLE: Real title',
    'CONTENT:',
    'body',
  ].join('\n'));
  assert.equal(r.title, 'Real title');
});

test('a response with no markers keeps ALL its content', () => {
  // Deliberately NOT promoting the first line to a title: that fabricates
  // metadata and hides the format failure instead of surfacing it.
  const r = parseCardResponse('Just some prose with no markers at all.');
  assert.equal(r.title, 'Untitled');
  assert.equal(r.content, 'Just some prose with no markers at all.');
});

// --- NOOP, in both directions ---------------------------------------------

test('NOOP is still NOOP, and tolerance cannot turn one into a card', () => {
  assert.equal(parseCardResponse(LIVE_ASSIST_NOOP).noop, true);
  assert.equal(parseCardResponse(`  ${LIVE_ASSIST_NOOP}  `).noop, true);
  // A NOOP that explains itself and happens to say TITLE must stay a NOOP.
  assert.equal(
    parseCardResponse(`${LIVE_ASSIST_NOOP} - nothing here worth a TITLE:`).noop,
    true,
  );
  // ...including behind a think block.
  assert.equal(parseCardResponse(`<think>nothing to add</think>\n${LIVE_ASSIST_NOOP}`).noop, true);
});

test('a real card that MENTIONS the noop token mid-body is not a noop', () => {
  const r = parseCardResponse(`TITLE: Real\nCONTENT:\nI would normally answer ${LIVE_ASSIST_NOOP} here.`);
  assert.equal(r.noop, false);
  assert.equal(r.title, 'Real');
});
