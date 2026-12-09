/**
 * The proactive-screen contract for the CHAT surface (Phase D).
 *
 * Proactive mode fires a turn with NO question in it: the screen changed, and
 * the agent is asked whether that is worth interrupting for. Almost always it
 * is not, so the overwhelmingly common outcome is a turn that must leave NO
 * trace -- no bubble, no history entry, nothing broadcast.
 *
 * THE TOKEN MUST BE A NEW ONE. `channel-router.js` matches
 * `text.startsWith('LIVE_ASSIST_NOOP')` and responds by calling
 * `resetSession()` and broadcasting `session_contaminated` -- it reads a Live
 * Assist NOOP arriving on the chat lane as evidence that the session has been
 * cross-wired. Reusing that token here would destroy the user's chat session
 * every single time the agent correctly decided to stay quiet, which on a quiet
 * screen is every turn.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHAT_SCREEN_NOOP,
  isChatScreenNoop,
  buildProactivePrompt,
  CHAT_PROACTIVE_MIN_MS,
  CHAT_PROACTIVE_DEFAULT_MS,
} from '../scripts/core/chat-screen-contract.js';
import { LIVE_ASSIST_NOOP } from '../scripts/dashboard/server/lib/live-assist-session.js';

// --- the token cannot trip the session-reset matcher -----------------------

test('the chat token CANNOT be read as a Live Assist NOOP', () => {
  // channel-router.js does `startsWith('LIVE_ASSIST_NOOP')` -> resetSession().
  // If this ever became true, every quiet proactive turn would silently wipe
  // the user's chat session and blame it on contamination.
  assert.notEqual(CHAT_SCREEN_NOOP, LIVE_ASSIST_NOOP);
  assert.equal(CHAT_SCREEN_NOOP.startsWith(LIVE_ASSIST_NOOP), false);
  assert.equal(LIVE_ASSIST_NOOP.startsWith(CHAT_SCREEN_NOOP), false);
});

// --- detection is tolerant in the ways models actually fail ----------------

test('a bare token is a NOOP', () => {
  assert.equal(isChatScreenNoop(CHAT_SCREEN_NOOP), true);
  assert.equal(isChatScreenNoop(`  ${CHAT_SCREEN_NOOP}\n`), true);
});

test('markdown decoration around the token is still a NOOP', () => {
  // Observed live on 2026-08-04: the configured local model wrapped its markers
  // in `**...**`, and an anchored match missed them. A NOOP that is missed
  // becomes a spurious interruption, which is the failure this whole mode has
  // to avoid.
  assert.equal(isChatScreenNoop(`**${CHAT_SCREEN_NOOP}**`), true);
  assert.equal(isChatScreenNoop(`> ${CHAT_SCREEN_NOOP}`), true);
});

test('a reasoning block before the token is stripped', () => {
  assert.equal(isChatScreenNoop(`<think>nothing has really changed</think>\n${CHAT_SCREEN_NOOP}`), true);
});

test('a NOOP that explains itself is still a NOOP', () => {
  assert.equal(isChatScreenNoop(`${CHAT_SCREEN_NOOP} -- they are just scrolling.`), true);
});

test('a real answer that MENTIONS the token is NOT a NOOP', () => {
  // Losing a genuine interjection is the worse error of the two: the person
  // never learns it existed.
  assert.equal(isChatScreenNoop(`You could answer ${CHAT_SCREEN_NOOP} here.`), false);
  assert.equal(isChatScreenNoop('The build is failing on line 42.'), false);
});

test('empty and non-string inputs are not NOOPs, and do not throw', () => {
  assert.equal(isChatScreenNoop(''), false);
  assert.equal(isChatScreenNoop(null), false);
  assert.equal(isChatScreenNoop(undefined), false);
  assert.equal(isChatScreenNoop(42), false);
});

// --- the prompt ------------------------------------------------------------

test('the proactive prompt states the NOOP contract using the exact token', () => {
  const p = buildProactivePrompt({ hasFrames: true });
  assert.ok(p.includes(CHAT_SCREEN_NOOP), 'the model cannot honour a token it was never given');
  assert.doesNotMatch(p, new RegExp(LIVE_ASSIST_NOOP), 'the wrong token here would reset the session');
});

test('the proactive prompt contains NO synthetic user question', () => {
  // Nobody asked anything. Inventing "what am I looking at?" would put words in
  // the person's mouth in their own transcript, and would also make the model
  // answer a question rather than judge whether to speak at all.
  const p = buildProactivePrompt({ hasFrames: true });
  assert.doesNotMatch(p, /what (am I|are they) looking at/i);
  assert.match(p, /nobody has asked|no one has asked|has not asked/i);
});

test('the prompt tells the model that staying silent is the NORMAL outcome', () => {
  const p = buildProactivePrompt({ hasFrames: true });
  assert.match(p, /most of the time|usually|normal/i);
});

test('the vision-stage form describes the screen instead of attaching it', () => {
  const described = buildProactivePrompt({ onScreen: 'a failing test run', hasFrames: false });
  assert.match(described, /## On screen/);
  assert.match(described, /a failing test run/);
  // It did NOT see the pixels, so it must not be told that it did.
  assert.doesNotMatch(described, /## Their screen/);
});

// --- the interval floor ----------------------------------------------------

test('the floor is minutes, not seconds', () => {
  // A NOOP is not free: it costs a FULL model turn on the shared session, and
  // this machine measured 43-58s for one screen turn on the configured local
  // model. The 20s live-assist floor would keep a local model permanently busy
  // answering questions nobody asked, and block the turns the person did.
  assert.equal(CHAT_PROACTIVE_MIN_MS, 120000);
  assert.equal(CHAT_PROACTIVE_DEFAULT_MS, 300000);
  assert.ok(CHAT_PROACTIVE_DEFAULT_MS >= CHAT_PROACTIVE_MIN_MS);
});
