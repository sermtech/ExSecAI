import { describe, it, expect } from 'vitest';
import { toNavProjects, unknownActivityKeys, defaultChatIdOf, chatNavKey, terminalNavKey, terminalTargetOf } from './nav-adapter';
import type { ChatProject } from '../../../lib/api/chat-projects';
import type { ChatActivityMap } from '../../../hooks/useChatActivity';
import { GENERAL_MANAGER_AGENT, MANAGER_GROUP_ID } from './nav-model';

function project(over: Partial<ChatProject> & Pick<ChatProject, 'id'>): ChatProject {
  return { name: over.id, directory: `E:/${over.id}`, kind: 'workspace', color: null, chats: [], terminals: [], ...over };
}
const chat = (id: string, over: Partial<ChatProject['chats'][number]> = {}) => ({
  id, title: `T-${id}`, backend: 'pi', updatedAt: '2026-09-27T10:00:00.000Z',
  pinned: false, archived: false, preview: null, parentChatId: null,
  model: null, agent: null, messageCount: null, costUsd: null, ...over,
});

describe('toNavProjects: the General Manager group', () => {
  const general = (chats: ReturnType<typeof chat>[]) => project({ id: 'general', name: 'General', kind: 'general', chats });

  it('moves General Manager chats out of General into their own group, placed just before General', () => {
    const list = toNavProjects([
      project({ id: 'ws1' }),
      general([chat('a'), chat('gm1', { agent: GENERAL_MANAGER_AGENT }), chat('b', { agent: 'writer' })]),
    ], {});
    expect(list.map((p) => p.id)).toEqual(['ws1', MANAGER_GROUP_ID, 'general']);
    const [, manager, gen] = list;
    expect(manager.name).toBe('Chief');
    // An AGENT group whose id is Chief's pack slug: the Agents tab lists it and the agent menu, wake button and persona reach its pack.
    expect([manager.id, manager.kind]).toEqual(['general-manager', 'agent']);
    expect(manager.chats.map((c) => c.chatId)).toEqual(['gm1']);
    expect(gen.chats.map((c) => c.chatId)).toEqual(['a', 'b']);
  });

  it('a manager chat keeps its General key and projectId, so every General action still reaches it', () => {
    const [manager] = toNavProjects([general([chat('gm1', { agent: GENERAL_MANAGER_AGENT })])], {});
    expect(manager.chats[0]).toMatchObject({ key: 'general/gm1', projectId: 'general' });
  });

  it('lists the group even with no manager chat (its + is where the first one starts), and terminals stay in General', () => {
    const idle = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null } as const;
    const list = toNavProjects([{ ...general([chat('a')]), terminals: [{ id: 't1', name: 'sh', alive: true, color: null, activity: idle }] }], {});
    expect(list.map((p) => [p.id, p.chats.map((c) => c.chatId)])).toEqual([[MANAGER_GROUP_ID, []], ['general', ['a', 't1']]]);
  });

  it('adds no group when the list has no General project', () => {
    expect(toNavProjects([project({ id: 'ws1' })], {}).map((p) => p.id)).toEqual(['ws1']);
  });
});

describe('toNavProjects: agent groups', () => {
  const general = project({ id: 'general', name: 'General', kind: 'general', chats: [chat('g1')] });
  const agent = (slug: string, over: Partial<ChatProject> = {}) => project({ id: slug, name: slug, kind: 'agent', color: '#0ea5e9', ...over });

  it('puts the agent groups between Chief and General, in server order, and the workspaces after', () => {
    const list = toNavProjects([general, agent('designer'), agent('researcher'), project({ id: 'ws1' })], {});
    expect(list.map((p) => p.id)).toEqual([MANAGER_GROUP_ID, 'designer', 'researcher', 'general', 'ws1']);
    expect(list[1]).toMatchObject({ kind: 'agent', name: 'designer', color: '#0ea5e9', agentError: null });
  });

  it('an agent chat keeps General key and projectId (main-socket actions and the live state reach it); only the group is the agent', () => {
    const [, group] = toNavProjects([general, agent('designer', { chats: [chat('c1', { agent: 'designer', backend: 'claude-code' })] })], {
      'general/c1': { state: 'unread' } as ChatActivityMap[string],
    });
    expect(group.chats[0]).toMatchObject({ key: 'general/c1', projectId: 'general', chatId: 'c1', state: 'unread', harness: 'claude-code', agent: 'designer' });
  });

  it('an agent whose pack does not load carries agentError; an agent with no chats is still listed', () => {
    const [, group] = toNavProjects([general, agent('broken', { agentError: 'agent.md body: bad' })], {});
    expect(group).toMatchObject({ id: 'broken', agentError: 'agent.md body: bad', chats: [] });
  });

  it('activity for an agent chat is known to the list (no refetch loop)', () => {
    const projects = [general, agent('designer', { chats: [chat('c1')] })];
    expect(unknownActivityKeys(projects, { 'general/c1': { state: 'running' } as ChatActivityMap[string] })).toEqual([]);
    expect(unknownActivityKeys(projects, { 'designer/c1': { state: 'running' } as ChatActivityMap[string] })).toEqual(['designer/c1']);
  });
});

describe('toNavProjects', () => {
  it('takes a chat state from the activity topic, and idle when the topic omits it', () => {
    const activity: ChatActivityMap = {
      'ws1/a': { workspaceId: 'ws1', chatId: 'a', state: 'running', startedAt: 1000, lastAction: 'Bash ls', harness: 'pi', title: null, errorText: null },
      'ws1/b': { workspaceId: 'ws1', chatId: 'b', state: 'error', startedAt: null, lastAction: null, harness: 'pi', title: null, errorText: 'boom' },
    };
    const [p] = toNavProjects([project({ id: 'ws1', chats: [chat('a'), chat('b'), chat('c')] })], activity);
    expect(p.chats.map((c) => c.state)).toEqual(['running', 'error', 'idle']);
    expect(p.chats[0]).toMatchObject({ startedAt: 1000, lastAction: 'Bash ls' });
    expect(p.chats[1].errorText).toBe('boom');
  });

  it('keys a chat <projectId>/<chatId> -- the SAME key the activity topic uses', () => {
    const [, p] = toNavProjects([project({ id: 'general', kind: 'general', chats: [chat('x')] })], {});
    expect(p.chats[0].key).toBe('general/x');
    expect(p.chats[0].key).toBe(chatNavKey('general', 'x'));
  });

  it('maps the backend to the harness, and REFUSES an unknown one rather than guessing', () => {
    const [p] = toNavProjects([project({ id: 'w', chats: [chat('a', { backend: 'claude-code' }), chat('b')] })], {});
    expect(p.chats.map((c) => c.harness)).toEqual(['claude-code', 'pi']);
    expect(() => toNavProjects([project({ id: 'w', chats: [chat('a', { backend: 'gpt' })] })], {})).toThrow(/gpt/);
  });

  it('names an untitled chat from its preview, and only then "New chat"', () => {
    const [, p] = toNavProjects([project({ id: 'general', kind: 'general', chats: [
      chat('a', { title: null, preview: 'what is on my calendar' }),
      chat('b', { title: null, preview: null }),
    ] })], {});
    expect(p.chats.map((c) => c.title)).toEqual(['what is on my calendar', 'New chat']);
  });

  it('a real title wins over the preview (the server reports a default title as null)', () => {
    const [p] = toNavProjects([project({ id: 'w', chats: [chat('c', { title: 'My real title', preview: 'ignored' })] })], {});
    expect(p.chats.map((c) => c.title)).toEqual(['My real title']);
  });

  it('carries updatedAt as epoch ms, and pinned / archived / branch flags', () => {
    const [p] = toNavProjects([project({ id: 'w', chats: [chat('a', { pinned: true, archived: true, parentChatId: 'z' })] })], {});
    expect(p.chats[0]).toMatchObject({ updatedAt: Date.parse('2026-09-27T10:00:00.000Z'), pinned: true, archived: true, branch: true });
  });

  const idleAct = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null } as const;

  it('lists terminals AFTER the chats as harness "terminal" rows, carrying alive, colour and activity', () => {
    const [p] = toNavProjects([project({
      id: 'w', chats: [chat('a')],
      terminals: [
        { id: 't1', name: 'vite', alive: true, color: 'teal', activity: idleAct },
        { id: 't2', name: 'old', alive: false, color: null, activity: { ...idleAct, status: 'stopped' } },
      ],
    })], {});
    expect(p.chats.map((c) => [c.key, c.harness, c.title, c.terminal?.alive, c.terminal?.color])).toEqual([
      ['w/a', 'pi', 'T-a', undefined, undefined],
      [terminalNavKey('w', 't1'), 'terminal', 'vite', true, 'teal'],
      [terminalNavKey('w', 't2'), 'terminal', 'old', false, null],
    ]);
    // A terminal row's chat state stays idle: its status is its own dot, not a chat state.
    expect(p.chats[1].state).toBe('idle');
    expect(p.chats[2].terminal?.activity.status).toBe('stopped');
  });

  it('the live activity of a terminal (the terminal-activity topic) wins over the row the list carried', () => {
    const [p] = toNavProjects(
      [project({ id: 'w', terminals: [{ id: 't1', name: 'vite', alive: true, color: null, activity: idleAct }] })],
      {},
      { t1: { ...idleAct, status: 'failed', exitCode: 2 } },
    );
    expect(p.chats[0].terminal?.activity).toMatchObject({ status: 'failed', exitCode: 2 });
  });

  it('carries model / messageCount / costUsd through, untouched (the detailed row fields)', () => {
    const [p] = toNavProjects([project({ id: 'w', chats: [
      chat('a', { model: 'pi/some-model', messageCount: 4, costUsd: 0.05 }),
      chat('b'), // all three null (a chat that has never been costed / has no model)
    ] })], {});
    expect(p.chats[0]).toMatchObject({ model: 'pi/some-model', messageCount: 4, costUsd: 0.05 });
    expect(p.chats[1]).toMatchObject({ model: null, agent: null, messageCount: null, costUsd: null });
  });

  it('keeps project order and fields', () => {
    const out = toNavProjects([project({ id: 'general', kind: 'general', name: 'General' }), project({ id: 'w' })], {});
    expect(out.map((p) => [p.id, p.kind, p.name])).toEqual([
      [MANAGER_GROUP_ID, 'agent', 'Chief'], ['general', 'general', 'General'], ['w', 'workspace', 'w'],
    ]);
  });

  it('carries the project colour the header band is tinted with (null for General and an unset one)', () => {
    const out = toNavProjects([project({ id: 'general', kind: 'general' }), project({ id: 'w', color: '#06b6d4' })], {});
    expect(out.map((p) => p.color)).toEqual([null, null, '#06b6d4']);
  });
});

describe('unknownActivityKeys', () => {
  it('names activity rows whose chat the list does not contain (a chat created elsewhere)', () => {
    const activity: ChatActivityMap = {
      'w/a': { workspaceId: 'w', chatId: 'a', state: 'unread', startedAt: null, lastAction: null, harness: 'pi', title: null, errorText: null },
      'w/new': { workspaceId: 'w', chatId: 'new', state: 'running', startedAt: 1, lastAction: null, harness: 'pi', title: null, errorText: null },
    };
    expect(unknownActivityKeys([project({ id: 'w', chats: [chat('a')] })], activity)).toEqual(['w/new']);
  });

  it('is empty when every row is known', () => {
    expect(unknownActivityKeys([project({ id: 'w', chats: [chat('a')] })], {})).toEqual([]);
  });
});

describe('defaultChatIdOf', () => {
  it('is the first non-archived chat in server order -- the manager default pick', () => {
    const p = project({ id: 'w', chats: [chat('old', { archived: true }), chat('b'), chat('c')] });
    expect(defaultChatIdOf(p)).toBe('b');
  });

  it('is the most recently UPDATED live chat, not the first in (newest-created) server order', () => {
    const p = project({ id: 'w', chats: [
      chat('newest', { updatedAt: '2026-10-29T08:00:00.000Z' }),
      chat('used', { updatedAt: '2026-10-29T09:00:00.000Z' }),
      chat('gone', { updatedAt: '2026-10-29T10:00:00.000Z', archived: true }),
    ] });
    expect(defaultChatIdOf(p)).toBe('used');
  });

  it('a pinned chat wins over a more recently updated one -- the server rule', () => {
    const p = project({ id: 'w', chats: [
      chat('pin', { pinned: true, updatedAt: '2026-10-01T00:00:00.000Z' }),
      chat('busy', { updatedAt: '2026-10-29T09:00:00.000Z' }),
    ] });
    expect(defaultChatIdOf(p)).toBe('pin');
  });

  it('is null when the project has no live chat (the caller waits, it does not invent one)', () => {
    expect(defaultChatIdOf(project({ id: 'w', chats: [chat('a', { archived: true })] }))).toBeNull();
    expect(defaultChatIdOf(undefined)).toBeNull();
  });
});

describe('terminalTargetOf: a terminal row as the row actions take it', () => {
  const activity = { status: 'running', exitCode: null, commandStartedAt: 5, lastFinish: null } as const;
  it('carries the terminal id (chatId), its name, colour and activity', () => {
    const row = { key: 'p/terminal:t1', projectId: 'p', chatId: 't1', title: 'server', harness: 'terminal' as const, state: 'idle' as const, terminal: { alive: true, color: 'teal', activity } };
    expect(terminalTargetOf(row)).toEqual({ id: 't1', name: 'server', color: 'teal', activity });
  });
  it('throws on a chat row rather than sending a chat id as a terminal id', () => {
    const row = { key: 'p/c1', projectId: 'p', chatId: 'c1', title: 'Chat', harness: 'pi' as const, state: 'idle' as const };
    expect(() => terminalTargetOf(row)).toThrow(/not a terminal row/);
  });
});
