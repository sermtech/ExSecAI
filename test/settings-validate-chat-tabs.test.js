/**
 * `chat_tabs` -- the chat panel's open agent tabs, ONE shared set across every
 * device and browser (components/chat/AGENTS.md "open tabs are remembered").
 * An unlisted settings key persists UNCHECKED (routes/AGENTS.md), so this key
 * ships with its validator: a malformed set would be adopted by every browser
 * on its next load.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSettings, MAX_CHAT_TABS } from '../scripts/dashboard/server/routes/system/settings.js';

const tab = (ws, chat) => ({ kind: 'agent', workspaceId: ws, chatId: chat });

test('chat_tabs: a well-formed set is accepted, active main or one of its tabs', () => {
  assert.equal(validateSettings({ chat_tabs: { tabs: [], activeKey: 'main' } }), null);
  assert.equal(validateSettings({ chat_tabs: { tabs: [tab('w1', 'c1'), tab('w2', 'c2')], activeKey: 'agent:w2/c2' } }), null);
});

test('chat_tabs: must be an object with a tabs array and an activeKey string', () => {
  assert.match(validateSettings({ chat_tabs: [] }) || '', /chat_tabs must be an object/);
  assert.match(validateSettings({ chat_tabs: null }) || '', /chat_tabs must be an object/);
  assert.match(validateSettings({ chat_tabs: { activeKey: 'main' } }) || '', /chat_tabs.tabs must be an array/);
  assert.match(validateSettings({ chat_tabs: { tabs: [] } }) || '', /chat_tabs.activeKey must be a string/);
});

test('chat_tabs: only agent tabs with non-empty ids are stored (main is implicit, the terminal is never saved)', () => {
  assert.match(validateSettings({ chat_tabs: { tabs: [{ kind: 'main' }], activeKey: 'main' } }) || '', /chat_tabs.tabs\[0\].kind must be "agent" or "terminal"/);
  assert.match(validateSettings({ chat_tabs: { tabs: [{ kind: 'nope' }], activeKey: 'main' } }) || '', /kind must be "agent" or "terminal"/);
  assert.match(validateSettings({ chat_tabs: { tabs: [tab('', 'c1')], activeKey: 'main' } }) || '', /chat_tabs.tabs\[0\].workspaceId must be a non-empty string/);
  assert.match(validateSettings({ chat_tabs: { tabs: [tab('w1', 7)], activeKey: 'main' } }) || '', /chat_tabs.tabs\[0\].chatId must be a non-empty string/);
  assert.match(validateSettings({ chat_tabs: { tabs: ['agent:w1/c1'], activeKey: 'main' } }) || '', /chat_tabs.tabs\[0\] must be an object/);
});

test('chat_tabs: a duplicate tab is refused', () => {
  assert.match(validateSettings({ chat_tabs: { tabs: [tab('w1', 'c1'), tab('w1', 'c1')], activeKey: 'main' } }) || '', /duplicate tab "agent:w1\/c1"/);
});

test('chat_tabs: activeKey must be main or the key of a saved tab', () => {
  assert.match(validateSettings({ chat_tabs: { tabs: [tab('w1', 'c1')], activeKey: 'terminal' } }) || '', /activeKey must be "main" or the key of a saved tab/);
  assert.match(validateSettings({ chat_tabs: { tabs: [tab('w1', 'c1')], activeKey: 'agent:w1/zz' } }) || '', /activeKey must be/);
});

test(`chat_tabs: more than MAX_CHAT_TABS tabs is refused`, () => {
  assert.equal(MAX_CHAT_TABS, 30);
  const ok = Array.from({ length: MAX_CHAT_TABS }, (_, i) => tab('w', `c${i}`));
  assert.equal(validateSettings({ chat_tabs: { tabs: ok, activeKey: 'main' } }), null);
  assert.match(validateSettings({ chat_tabs: { tabs: [...ok, tab('w', 'extra')], activeKey: 'main' } }) || '', /at most 30 tabs/);
});

// Split view (docs/plans/2026-10-30-chat-split-view.md): the chat beside the
// focused one, remembered across devices. Optional; absent = nothing remembered.
test('chat_tabs.split: a well-formed split is accepted, the other chat main or a saved tab', () => {
  const tabs = [tab('w1', 'c1'), tab('w2', 'c2')];
  assert.equal(validateSettings({ chat_tabs: { tabs, activeKey: 'agent:w1/c1', split: { open: true, otherKey: 'agent:w2/c2', side: 'left' } } }), null);
  assert.equal(validateSettings({ chat_tabs: { tabs, activeKey: 'agent:w1/c1', split: { open: false, otherKey: 'main', side: 'right' } } }), null);
});

test('chat_tabs.split: malformed fields are refused, naming chat_tabs.split', () => {
  const tabs = [tab('w1', 'c1'), tab('w2', 'c2')];
  const bad = (split) => validateSettings({ chat_tabs: { tabs, activeKey: 'agent:w1/c1', split } }) || '';
  assert.match(bad(null), /chat_tabs.split must be an object/);
  assert.match(bad([]), /chat_tabs.split must be an object/);
  assert.match(bad({ open: 'yes', otherKey: 'main', side: 'left' }), /chat_tabs.split.open must be true or false/);
  assert.match(bad({ open: true, otherKey: 'main', side: 'top' }), /chat_tabs.split.side must be "left" or "right"/);
  assert.match(bad({ open: true, otherKey: 'agent:w9/zz', side: 'left' }), /chat_tabs.split.otherKey must be "main", a pinned General chat/);
  assert.match(bad({ open: true, otherKey: 7, side: 'left' }), /chat_tabs.split.otherKey must be "main", a pinned General chat/);
});

test('chat_tabs.split: the other chat can never be the focused one', () => {
  const tabs = [tab('w1', 'c1')];
  assert.match(validateSettings({ chat_tabs: { tabs, activeKey: 'agent:w1/c1', split: { open: true, otherKey: 'agent:w1/c1', side: 'left' } } }) || '',
    /chat_tabs.split.otherKey must differ from activeKey/);
  assert.match(validateSettings({ chat_tabs: { tabs, activeKey: 'main', split: { open: false, otherKey: 'main', side: 'left' } } }) || '',
    /chat_tabs.split.otherKey must differ from activeKey/);
});

// Any chat in either pane (owner 2026-10-30): a second General chat sits in the
// other pane as a pinned pane, key `general:<chatId>` (client chat-tabs.ts#generalPaneKey).
test('chat_tabs.split: a pinned General chat is accepted as the other pane; an empty id is not', () => {
  const tabs = [tab('w1', 'c1')];
  const split = (otherKey) => validateSettings({ chat_tabs: { tabs, activeKey: 'agent:w1/c1', split: { open: true, otherKey, side: 'left' } } });
  assert.equal(split('general:g1'), null);
  assert.equal(validateSettings({ chat_tabs: { tabs, activeKey: 'main', split: { open: true, otherKey: 'general:g1', side: 'left' } } }), null);
  assert.match(split('general:') || '', /chat_tabs.split.otherKey must be "main", a pinned General chat/);
});

// A terminal in the split (docs/plans/2026-11-09-split-terminal-pane.md): saved as a tab
// ONLY while the split names it -- in the other pane, or focused beside another pane.
const term = (projectId, id) => ({ kind: 'terminal', projectId, id });

test('chat_tabs: a terminal in the split is accepted, in the other pane or focused', () => {
  const beside = { tabs: [tab('w1', 'c1'), term('w1', 't1')], activeKey: 'agent:w1/c1', split: { open: true, otherKey: 'terminal:w1/t1', side: 'left' } };
  assert.equal(validateSettings({ chat_tabs: beside }), null);
  const focused = { tabs: [tab('w1', 'c1'), term('general', 't1')], activeKey: 'terminal:general/t1', split: { open: false, otherKey: 'agent:w1/c1', side: 'right' } };
  assert.equal(validateSettings({ chat_tabs: focused }), null);
});

test('chat_tabs: a terminal the split does not name is refused (terminals are saved only in a split)', () => {
  assert.match(validateSettings({ chat_tabs: { tabs: [term('w1', 't1')], activeKey: 'main' } }) || '',
    /chat_tabs.tabs\[0\] is a terminal the split does not name/);
  assert.match(validateSettings({ chat_tabs: { tabs: [term('w1', 't1')], activeKey: 'terminal:w1/t1' } }) || '',
    /chat_tabs.tabs\[0\] is a terminal the split does not name/);
});

test('chat_tabs: a terminal tab needs a non-empty projectId and id', () => {
  const split = { open: true, otherKey: 'terminal:w1/t1', side: 'left' };
  assert.match(validateSettings({ chat_tabs: { tabs: [term('', 't1')], activeKey: 'main', split } }) || '', /chat_tabs.tabs\[0\].projectId must be a non-empty string/);
  assert.match(validateSettings({ chat_tabs: { tabs: [term('w1', null)], activeKey: 'main', split } }) || '', /chat_tabs.tabs\[0\].id must be a non-empty string/);
});

// docs/plans/2026-11-09-two-terminal-panes.md AC5: two terminals of DIFFERENT projects
// may sit side by side; two of the SAME project may not (one surface per project).
test('chat_tabs: two terminals of the same project side by side are refused', () => {
  const both = { tabs: [term('w1', 't1'), term('w1', 't2')], activeKey: 'terminal:w1/t1', split: { open: true, otherKey: 'terminal:w1/t2', side: 'left' } };
  assert.match(validateSettings({ chat_tabs: both }) || '', /chat_tabs.split cannot put a terminal beside a terminal of the same project/);
});

test('chat_tabs: two terminals of different projects side by side are accepted, both saved', () => {
  const both = { tabs: [term('w1', 't1'), term('w2', 't2')], activeKey: 'terminal:w1/t1', split: { open: true, otherKey: 'terminal:w2/t2', side: 'left' } };
  assert.equal(validateSettings({ chat_tabs: both }), null);
});

test('chat_tabs: a third terminal the split does not name is still refused', () => {
  const three = { tabs: [term('w1', 't1'), term('w2', 't2'), term('w3', 't3')], activeKey: 'terminal:w1/t1', split: { open: true, otherKey: 'terminal:w2/t2', side: 'left' } };
  assert.match(validateSettings({ chat_tabs: three }) || '', /chat_tabs.tabs\[2\] is a terminal the split does not name/);
});
