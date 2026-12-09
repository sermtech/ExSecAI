/**
 * `chat_panes` and `chat_nav` -- both persist the chat panel's Projects > Chats
 * left pane, and until now `chat_panes` had NO validator entry (recorded as a
 * standing gap in components/chat/AGENTS.md): an unlisted key persists
 * UNCHECKED (validateSettings walks FIELD_VALIDATORS, not the request body),
 * which is the `chat_backend` silent-breakage shape this file's header warns
 * about. `chat_nav` (detail level + focus toggle + collapsed set, added
 * 2026-09-27 alongside the navigator's view menu) gets a real shape check from
 * day one instead of repeating that gap.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSettings } from '../scripts/dashboard/server/routes/system/settings.js';

// --- chat_panes ---------------------------------------------------------

test('chat_panes: a well-formed per-mode patch is accepted', () => {
  assert.equal(validateSettings({
    chat_panes: {
      docked: { leftOpen: true, rightOpen: false, leftWidth: 300, rightWidth: 260, rightTab: 'changes' },
      fullscreen: {},
    },
  }), null);
});

test('chat_panes: must be an object, not an array or a scalar', () => {
  assert.match(validateSettings({ chat_panes: [] }) || '', /chat_panes must be an object/);
  assert.match(validateSettings({ chat_panes: 'nope' }) || '', /chat_panes must be an object/);
});

test('chat_panes: an unknown mode is refused', () => {
  assert.match(validateSettings({ chat_panes: { phone: { leftOpen: true } } }) || '', /unknown mode "phone"/);
});

test('chat_panes: wrong field types are refused per field', () => {
  assert.match(validateSettings({ chat_panes: { docked: { leftOpen: 'yes' } } }) || '', /leftOpen must be a boolean/);
  assert.match(validateSettings({ chat_panes: { docked: { leftWidth: '300' } } }) || '', /leftWidth must be a number/);
  assert.match(validateSettings({ chat_panes: { docked: { rightTab: 'nope' } } }) || '', /rightTab must be one of/);
});

// --- chat_nav ------------------------------------------------------------

test('chat_nav: a well-formed state is accepted', () => {
  assert.equal(validateSettings({
    chat_nav: {
      modes: {
        docked: { detail: 'compact', focus: true },
        floating: { detail: 'compact', focus: true },
        fullscreen: { detail: 'standard', focus: false },
        phone: { detail: 'compact', focus: true },
      },
      collapsed: ['ws-1', 'ws-2'],
    },
  }), null);
});

test('chat_nav: must be an object', () => {
  assert.match(validateSettings({ chat_nav: [] }) || '', /chat_nav must be an object/);
});

test('chat_nav: an unknown mode name is refused', () => {
  assert.match(validateSettings({ chat_nav: { modes: { tablet: { detail: 'compact' } } } }) || '', /unknown mode "tablet"/);
});

test('chat_nav: an unknown detail value is refused', () => {
  assert.match(validateSettings({ chat_nav: { modes: { docked: { detail: 'huge' } } } }) || '', /detail must be one of/);
});

test('chat_nav: focus must be a boolean', () => {
  assert.match(validateSettings({ chat_nav: { modes: { docked: { focus: 'on' } } } }) || '', /focus must be a boolean/);
});

test('chat_nav: collapsed must be an array of strings', () => {
  assert.match(validateSettings({ chat_nav: { collapsed: 'ws-1' } }) || '', /collapsed must be an array of strings/);
  assert.match(validateSettings({ chat_nav: { collapsed: [1, 2] } }) || '', /collapsed must be an array of strings/);
});

test('chat_nav: an empty object (no modes, no collapsed) is legal -- both keys are optional', () => {
  assert.equal(validateSettings({ chat_nav: {} }), null);
});

// --- chat_nav findability keys (docs/plans/2026-11-06-chat-nav-findability.md AC9, AC10, AC13)

test('chat_nav: expandedAll, quietOpen and order are accepted when well formed', () => {
  assert.equal(validateSettings({ chat_nav: { expandedAll: ['ws-1'], quietOpen: true, order: ['general', 'ws-1'] } }), null);
  assert.equal(validateSettings({ chat_nav: { expandedAll: [], quietOpen: false, order: [] } }), null);
});

test('chat_nav: expandedAll must be an array of strings', () => {
  assert.match(validateSettings({ chat_nav: { expandedAll: 'ws-1' } }) || '', /expandedAll must be an array of strings/);
  assert.match(validateSettings({ chat_nav: { expandedAll: [1] } }) || '', /expandedAll must be an array of strings/);
});

test('chat_nav: quietOpen must be a boolean', () => {
  assert.match(validateSettings({ chat_nav: { quietOpen: 'yes' } }) || '', /quietOpen must be a boolean/);
});

test('chat_nav: order is unique strings, at most 200', () => {
  assert.match(validateSettings({ chat_nav: { order: [3] } }) || '', /order must be an array of strings/);
  assert.match(validateSettings({ chat_nav: { order: ['a', 'a'] } }) || '', /order has a duplicate "a"/);
  const many = Array.from({ length: 201 }, (_, i) => `ws-${i}`);
  assert.match(validateSettings({ chat_nav: { order: many } }) || '', /order holds at most 200/);
});

test('chat_nav: a mode may hold the panel tab (scope) and the sliders state (filtersOpen)', () => {
  assert.equal(validateSettings({ chat_nav: { modes: { docked: { scope: 'agents', filtersOpen: false }, phone: { scope: 'rooms', filtersOpen: true } } } }), null);
  assert.match(validateSettings({ chat_nav: { modes: { docked: { scope: 'people' } } } }) || '', /scope must be one of/);
  assert.match(validateSettings({ chat_nav: { modes: { docked: { filtersOpen: 'yes' } } } }) || '', /filtersOpen must be a boolean/);
});

test('drift: the server scope list equals the client NAV_SCOPES keys', async () => {
  const { readFile } = await import('node:fs/promises');
  const client = await readFile(new URL('../scripts/dashboard/client/src/components/chat/nav/scope-model.ts', import.meta.url), 'utf8');
  const server = await readFile(new URL('../scripts/dashboard/server/routes/system/settings.js', import.meta.url), 'utf8');
  const block = client.slice(client.indexOf('export const NAV_SCOPES'), client.indexOf('];', client.indexOf('export const NAV_SCOPES')));
  const clientKeys = [...block.matchAll(/key: '([a-z]+)'/g)].map((m) => m[1]);
  const serverKeys = JSON.parse(server.match(/const CHAT_NAV_SCOPES = (\[[^\]]*\]);/)[1].replace(/'/g, '"'));
  assert.ok(clientKeys.length >= 4, 'found the client keys');
  assert.deepEqual(serverKeys, clientKeys);
});
