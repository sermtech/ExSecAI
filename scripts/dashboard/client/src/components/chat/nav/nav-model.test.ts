import { describe, it, expect } from 'vitest';
import {
  isLoud,
  projectRollup,
  overallLoudest,
  filterProjects,
  elapsedLabel,
  ageLabel,
  harnessChipLabel,
  projectsMatchingQuery,
  computeExpandedProjects,
  formatChatMeta,
  activeChats,
  groupActiveByProject,
  isLiveChat,
  liveCount,
  filterChats,
  matchChat,
  matchProjectName,
  searchChats,
  RECENT_ACTIVE_WINDOW_MS,
  managerChatOf,
  isGeneralManagerChatIn,
  isGeneralChatIn,
  generalChatOf,
  GENERAL_MANAGER_AGENT,
  isAttention,
  projectRows,
  NEWEST_SHOWN,
  isQuietProject,
  MANAGER_GROUP_ID,
  QUIET_AFTER_MS,
  attentionCounts,
  orderProjects,
  moveInOrder,
  moveBefore,
  placeSubset,
  anythingRunning,
  runningElsewhere,
  harnessName,
  chatIdentity,
  disambiguatedTitles,
  EMPTY_CHAT_TITLE,
} from './nav-model';
import type { NavChat, NavProject } from './types';

function chat(overrides: Partial<NavChat> & Pick<NavChat, 'key' | 'chatId'>): NavChat {
  return {
    projectId: 'p1',
    title: 'Untitled chat',
    harness: 'pi',
    state: 'idle',
    ...overrides,
  };
}

const NO_OPEN: ReadonlySet<string> = new Set();

// Open chats' "Running elsewhere" (2026-10-28): running agents not open as a tab.
describe('runningElsewhere', () => {
  const projects: NavProject[] = [
    { id: 'p1', name: 'one', kind: 'workspace', chats: [
      chat({ key: 'a', chatId: 'a', state: 'running', updatedAt: 100 }),
      chat({ key: 'b', chatId: 'b', state: 'running', updatedAt: 300 }),
      chat({ key: 'c', chatId: 'c', state: 'idle', updatedAt: 400 }),
      chat({ key: 'd', chatId: 'd', state: 'running', updatedAt: 500, archived: true }),
    ] },
    { id: 'p2', name: 'two', kind: 'workspace', chats: [
      chat({ key: 'e', chatId: 'e', projectId: 'p2', state: 'running', updatedAt: 200 }),
      chat({ key: 't', chatId: 't', projectId: 'p2', state: 'running', harness: 'terminal', updatedAt: 600 }),
    ] },
  ] as NavProject[];

  it('every running agent chat that is not open, newest first; never idle, archived or a terminal', () => {
    expect(runningElsewhere(projects, ['a']).map((c) => c.key)).toEqual(['b', 'e']);
  });

  it('nothing when every running chat is open', () => {
    expect(runningElsewhere(projects, ['a', 'b', 'e'])).toEqual([]);
  });
});

describe('isLoud', () => {
  it('is true for running, queued and error', () => {
    expect(isLoud(chat({ key: 'a', chatId: 'a', state: 'running' }))).toBe(true);
    expect(isLoud(chat({ key: 'b', chatId: 'b', state: 'queued' }))).toBe(true);
    expect(isLoud(chat({ key: 'c', chatId: 'c', state: 'error' }))).toBe(true);
  });

  it('is false for unread and idle', () => {
    expect(isLoud(chat({ key: 'd', chatId: 'd', state: 'unread' }))).toBe(false);
    expect(isLoud(chat({ key: 'e', chatId: 'e', state: 'idle' }))).toBe(false);
  });
});

describe('projectRollup', () => {
  it('counts each state and picks the loudest by priority error > running > queued > unread > idle', () => {
    const project: NavProject = {
      id: 'p1',
      name: 'exsecai',
      kind: 'workspace',
      chats: [
        chat({ key: '1', chatId: '1', state: 'running' }),
        chat({ key: '2', chatId: '2', state: 'running' }),
        chat({ key: '3', chatId: '3', state: 'queued' }),
        chat({ key: '4', chatId: '4', state: 'unread' }),
      ],
    };
    const rollup = projectRollup(project);
    expect(rollup).toEqual({ running: 2, queued: 1, error: 0, unread: 1, loudest: 'running' });
  });

  it('error outranks running even when running has more chats', () => {
    const project: NavProject = {
      id: 'p1',
      name: 'butler',
      kind: 'workspace',
      chats: [
        chat({ key: '1', chatId: '1', state: 'running' }),
        chat({ key: '2', chatId: '2', state: 'running' }),
        chat({ key: '3', chatId: '3', state: 'error' }),
      ],
    };
    expect(projectRollup(project).loudest).toBe('error');
  });

  it('excludes archived chats from every count and from the loudest pick', () => {
    const project: NavProject = {
      id: 'p1',
      name: 'General',
      kind: 'general',
      chats: [
        chat({ key: '1', chatId: '1', state: 'error', archived: true }),
        chat({ key: '2', chatId: '2', state: 'unread' }),
      ],
    };
    const rollup = projectRollup(project);
    expect(rollup.error).toBe(0);
    expect(rollup.loudest).toBe('unread');
  });

  it('is idle when every chat is idle or the project is empty', () => {
    expect(projectRollup({ id: 'p1', name: 'CHURCH', kind: 'workspace', chats: [] }).loudest).toBe('idle');
  });
});

describe('overallLoudest', () => {
  it('picks the loudest state across every project, same priority as projectRollup', () => {
    const projects: NavProject[] = [
      { id: 'p1', name: 'a', kind: 'workspace', chats: [chat({ key: '1', chatId: '1', state: 'unread' })] },
      { id: 'p2', name: 'b', kind: 'workspace', chats: [chat({ key: '2', chatId: '2', state: 'running' })] },
    ];
    expect(overallLoudest(projects)).toBe('running');
  });

  it('is idle when nothing is loud, including an empty project list', () => {
    expect(overallLoudest([{ id: 'p1', name: 'a', kind: 'workspace', chats: [] }])).toBe('idle');
    expect(overallLoudest([])).toBe('idle');
  });
});

describe('filterProjects', () => {
  const projects: NavProject[] = [
    {
      id: 'p1',
      name: 'exsecai',
      kind: 'workspace',
      chats: [
        chat({ key: '1', chatId: '1', title: 'Chat redesign plan', state: 'running' }),
        chat({ key: '2', chatId: '2', title: 'Dedupe chat stores', state: 'unread', pinned: true }),
        chat({ key: '3', chatId: '3', title: 'Old and gone', state: 'idle', archived: true }),
      ],
    },
    {
      id: 'p2',
      name: 'butler',
      kind: 'workspace',
      chats: [chat({ key: '4', chatId: '4', title: 'Barge-in stop semantics', state: 'idle' })],
    },
  ];

  it('the archived filter shows ONLY archived chats -- the only way back to one (unarchive)', () => {
    const result = filterProjects(projects, 'archived', '', NO_OPEN);
    expect(result.flatMap((p) => p.chats.map((c) => c.key))).toEqual(['3']);
  });

  it('matches the query against a chat preview too (the retired history panel searched it)', () => {
    const withPreview: NavProject[] = [{
      id: 'g', name: 'General', kind: 'general',
      chats: [chat({ key: 'g1', chatId: 'g1', title: 'Morning', preview: 'triage the inbox' })],
    }];
    expect(filterProjects(withPreview, 'all', 'inbox', NO_OPEN).flatMap((p) => p.chats)).toHaveLength(1);
  });

  it('hides archived chats under every other filter', () => {
    const result = filterProjects(projects, 'all', '', NO_OPEN);
    const ids = result.flatMap((p) => p.chats.map((c) => c.key));
    expect(ids).not.toContain('3');
  });

  it('filters by running/unread/pinned and drops projects left with nothing', () => {
    expect(filterProjects(projects, 'running', '', NO_OPEN).map((p) => p.id)).toEqual(['p1']);
    expect(filterProjects(projects, 'unread', '', NO_OPEN).map((p) => p.id)).toEqual(['p1']);
    expect(filterProjects(projects, 'pinned', '', NO_OPEN).map((p) => p.id)).toEqual(['p1']);
  });

  it('keeps a project with no chats under "all" with no query -- its first chat is started from its row', () => {
    const withEmpty: NavProject[] = [...projects, { id: 'p3', name: 'fresh', kind: 'workspace', chats: [] }];
    expect(filterProjects(withEmpty, 'all', '', NO_OPEN).map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
    // Narrowing (a filter or a query) still drops a project left with nothing to show.
    expect(filterProjects(withEmpty, 'running', '', NO_OPEN).map((p) => p.id)).toEqual(['p1']);
    expect(filterProjects(withEmpty, 'all', 'barge', NO_OPEN).map((p) => p.id)).toEqual(['p2']);
  });

  it('matches the query against the title case-insensitively', () => {
    const result = filterProjects(projects, 'all', 'BARGE', NO_OPEN);
    expect(result).toHaveLength(1);
    expect(result[0].chats).toHaveLength(1);
    expect(result[0].chats[0].key).toBe('4');
  });

  it('an empty query matches everything (minus archived)', () => {
    const result = filterProjects(projects, 'all', '   ', NO_OPEN);
    expect(result.flatMap((p) => p.chats)).toHaveLength(3);
  });
});

describe('elapsedLabel', () => {
  it('renders m:ss under an hour', () => {
    expect(elapsedLabel(1000, 1000 + 4 * 60_000 + 12_000)).toBe('4:12');
  });

  it('renders h:mm:ss at or past one hour', () => {
    expect(elapsedLabel(0, 3661_000)).toBe('1:01:01');
  });

  it('is empty with no startedAt', () => {
    expect(elapsedLabel(undefined, 1000)).toBe('');
  });

  it('never goes negative for a clock that has not caught up yet', () => {
    expect(elapsedLabel(2000, 1000)).toBe('0:00');
  });
});

describe('ageLabel', () => {
  it('is "now" under a minute', () => {
    expect(ageLabel(1000, 1000 + 59_000)).toBe('now');
  });

  it('renders minutes, then hours, then days', () => {
    expect(ageLabel(0, 6 * 60_000)).toBe('6m');
    expect(ageLabel(0, 2 * 3600_000)).toBe('2h');
    expect(ageLabel(0, 3 * 86_400_000)).toBe('3d');
  });

  it('is empty with no updatedAt', () => {
    expect(ageLabel(undefined, 1000)).toBe('');
  });
});

describe('harnessChipLabel', () => {
  it('maps each harness to its mock D chip text', () => {
    expect(harnessChipLabel('pi')).toBe('pi');
    expect(harnessChipLabel('claude-code')).toBe('claude');
    expect(harnessChipLabel('terminal')).toBe('>_');
  });
});

describe('projectsMatchingQuery', () => {
  const projects: NavProject[] = [
    { id: 'p1', name: 'one', kind: 'workspace', chats: [chat({ key: 'a', chatId: 'a', title: 'Fix the login bug' })] },
    { id: 'p2', name: 'two', kind: 'workspace', chats: [chat({ key: 'b', chatId: 'b', title: 'Untitled', preview: 'about the login page' })] },
    { id: 'p3', name: 'three', kind: 'workspace', chats: [chat({ key: 'c', chatId: 'c', title: 'Deploy notes' })] },
    { id: 'p4', name: 'four', kind: 'workspace', chats: [chat({ key: 'd', chatId: 'd', title: 'login somewhere', archived: true })] },
  ];

  it('matches on title or preview, case-insensitively', () => {
    expect(projectsMatchingQuery(projects, 'LOGIN')).toEqual(new Set(['p1', 'p2']));
  });

  it('an empty (or whitespace) query matches no project', () => {
    expect(projectsMatchingQuery(projects, '')).toEqual(new Set());
    expect(projectsMatchingQuery(projects, '   ')).toEqual(new Set());
  });

  it('never matches through an archived chat', () => {
    expect(projectsMatchingQuery(projects, 'somewhere')).toEqual(new Set());
  });
});

describe('formatChatMeta', () => {
  it('joins model, cost and message count with " - "', () => {
    expect(formatChatMeta(chat({ key: 'a', chatId: 'a', model: 'pi/glm', costUsd: 0.05, messageCount: 4 })))
      .toBe('pi/glm - $0.05 - 4 msgs');
  });

  it('a known zero cost prints $0.00', () => {
    expect(formatChatMeta(chat({ key: 'a', chatId: 'a', model: 'pi/glm', costUsd: 0, messageCount: 1 })))
      .toBe('pi/glm - $0.00 - 1 msgs');
  });

  it('omits a null/unknown part instead of printing "null" or a fabricated cost', () => {
    expect(formatChatMeta(chat({ key: 'a', chatId: 'a', model: null, costUsd: null, messageCount: 4 }))).toBe('4 msgs');
    expect(formatChatMeta(chat({ key: 'a', chatId: 'a', model: 'pi/glm', costUsd: null, messageCount: null }))).toBe('pi/glm');
  });

  it('is empty when nothing is known', () => {
    expect(formatChatMeta(chat({ key: 'a', chatId: 'a' }))).toBe('');
  });
});

describe('computeExpandedProjects', () => {
  const ids = ['general', 'p1', 'p2'];

  it('focus ON: only the active project, plus manual-open and query matches', () => {
    const result = computeExpandedProjects(ids, {
      focus: true,
      activeProjectId: 'general',
      manualOpen: new Set(['p1']),
      matchingProjectIds: new Set(['p2']),
      collapsed: new Set(),
    });
    expect(result).toEqual(new Set(['general', 'p1', 'p2']));
  });

  it('focus ON, nothing else supplied: exactly the active project', () => {
    const result = computeExpandedProjects(ids, {
      focus: true,
      activeProjectId: 'p1',
      manualOpen: new Set(),
      matchingProjectIds: new Set(),
      collapsed: new Set(['p1']), // collapsed is IGNORED while focus is on
    });
    expect(result).toEqual(new Set(['p1']));
  });

  it('focus OFF: every project except the manually-collapsed ones', () => {
    const result = computeExpandedProjects(ids, {
      focus: false,
      activeProjectId: 'general',
      manualOpen: new Set(['p1']), // ignored while focus is off
      matchingProjectIds: new Set(),
      collapsed: new Set(['p2']),
    });
    expect(result).toEqual(new Set(['general', 'p1']));
  });
});

describe('the Open filter', () => {
  const projects: NavProject[] = [
    { id: 'p1', name: 'one', kind: 'workspace', chats: [
      chat({ key: 'p1/a', chatId: 'a' }),
      chat({ key: 'p1/b', chatId: 'b', archived: true }),
    ] },
    { id: 'p2', name: 'two', kind: 'workspace', chats: [chat({ key: 'p2/c', chatId: 'c', projectId: 'p2' })] },
  ];

  it('shows only chats open in a tab (never an archived one), dropping projects with none', () => {
    const open = new Set(['p1/a', 'p1/b']);
    const result = filterProjects(projects, 'open', '', open);
    expect(result.map((p) => p.id)).toEqual(['p1']);
    expect(result[0].chats.map((c) => c.key)).toEqual(['p1/a']);
  });

  it('filterChats applies the same rule to a flat list (the Active group)', () => {
    const flat = projects.flatMap((p) => p.chats);
    const names = new Map(projects.map((p) => [p.id, p.name]));
    expect(filterChats(flat, 'open', '', new Set(['p2/c']), names).map((c) => c.key)).toEqual(['p2/c']);
    expect(filterChats(flat, 'all', '', NO_OPEN, names).map((c) => c.key)).toEqual(['p1/a', 'p2/c']);
    // The query reaches the project NAME through the map (a flat list spans projects).
    expect(filterChats(flat, 'all', 'two', NO_OPEN, names).map((c) => c.key)).toEqual(['p2/c']);
  });
});

describe("activeChats (the navigator's Active group)", () => {
  const NOW = Date.parse('2026-10-01T12:00:00Z');
  const HOUR = 3600 * 1000;
  const projects: NavProject[] = [
    { id: 'p1', name: 'one', kind: 'workspace', chats: [
      chat({ key: 'p1/old-open', chatId: 'old-open', updatedAt: NOW - 50 * HOUR }),
      chat({ key: 'p1/recent', chatId: 'recent', updatedAt: NOW - 1 * HOUR }),
      chat({ key: 'p1/stale', chatId: 'stale', updatedAt: NOW - 5 * HOUR }),
      chat({ key: 'p1/archived', chatId: 'archived', updatedAt: NOW - 1000, archived: true }),
    ] },
    { id: 'p2', name: 'two', kind: 'workspace', chats: [
      chat({ key: 'p2/newest', chatId: 'newest', projectId: 'p2', updatedAt: NOW - 60 * 1000 }),
      chat({ key: 'p2/open-recent', chatId: 'open-recent', projectId: 'p2', updatedAt: NOW - 2 * HOUR }),
      chat({ key: 'p2/edge', chatId: 'edge', projectId: 'p2', updatedAt: NOW - RECENT_ACTIVE_WINDOW_MS }),
      // A terminal row carries no updatedAt: it is never "recent", only open.
      chat({ key: 'p2/terminal:t', chatId: 't', projectId: 'p2', harness: 'terminal' }),
    ] },
  ];

  it('is four hours', () => {
    expect(RECENT_ACTIVE_WINDOW_MS).toBe(4 * HOUR);
  });

  it('lists open-tab chats first in tab order, then recent ones newest first, with no duplicates', () => {
    const open = ['p2/open-recent', 'p1/old-open'];
    expect(activeChats(projects, open, NOW).map((c) => c.key)).toEqual([
      'p2/open-recent', 'p1/old-open', 'p2/newest', 'p1/recent', 'p2/edge',
    ]);
  });

  it('excludes archived chats even when open, and ignores open keys the list does not have', () => {
    expect(activeChats(projects, ['p1/archived', 'gone/x', 'p2/terminal:t'], NOW).map((c) => c.key)).toEqual([
      'p2/terminal:t', 'p2/newest', 'p1/recent', 'p2/open-recent', 'p2/edge',
    ]);
  });

  it('nothing open and nothing recent is an empty list', () => {
    expect(activeChats(projects, [], NOW + 100 * HOUR)).toEqual([]);
  });

  describe('running chats come first', () => {
    const mk = (key: string, extra: Partial<NavChat> = {}) =>
      chat({ key, chatId: key, updatedAt: NOW - 1 * HOUR, ...extra });
    const group = (chats: NavChat[], open: string[]) =>
      activeChats([{ id: 'p1', name: 'one', kind: 'workspace', chats }], open, NOW).map((c) => c.key);

    it('a running open tab later in openKeys moves above earlier non-running open tabs', () => {
      const chats = [mk('a'), mk('b'), mk('c', { state: 'running' })];
      expect(group(chats, ['a', 'b', 'c'])).toEqual(['c', 'a', 'b']);
    });

    it('a running recent (non-open) chat moves above non-running open tabs', () => {
      const chats = [mk('a'), mk('r', { state: 'running' })];
      expect(group(chats, ['a'])).toEqual(['r', 'a']);
    });

    it('keeps the current relative order inside each half', () => {
      const chats = [
        mk('o1'), mk('o2', { state: 'running' }), mk('o3'), mk('o4', { state: 'running' }),
        mk('r1', { updatedAt: NOW - 3 * HOUR }), mk('r2', { state: 'running', updatedAt: NOW - 2 * HOUR }),
        mk('r3', { updatedAt: NOW - 30 * 60 * 1000 }),
      ];
      expect(group(chats, ['o1', 'o2', 'o3', 'o4'])).toEqual(['o2', 'o4', 'r2', 'o1', 'o3', 'r3', 'r1']);
    });

    it('queued and error are not live', () => {
      const chats = [mk('a'), mk('q', { state: 'queued' }), mk('e', { state: 'error' })];
      expect(group(chats, ['a', 'q', 'e'])).toEqual(['a', 'q', 'e']);
    });

    it('a running terminal row is not live and keeps its place', () => {
      const chats = [mk('a'), mk('t', { harness: 'terminal', state: 'running' }), mk('c', { state: 'running' })];
      expect(group(chats, ['a', 't', 'c'])).toEqual(['c', 'a', 't']);
    });
  });
});

describe('groupActiveByProject (the Active group, by project)', () => {
  const at = (key: string, projectId: string, updatedAt: number | undefined, state: NavChat['state'] = 'idle') =>
    chat({ key, chatId: key, projectId, updatedAt, state, ...(state === 'running' ? { startedAt: 0 } : {}) });
  const keys = (groups: ReturnType<typeof groupActiveByProject>) => groups.map((g) => [g.projectId, g.chats.map((c) => c.key)]);

  it('puts every project with a running chat first, then the rest; each band newest first', () => {
    // activeChats' order: live first, then open tabs, then recent.
    const chats = [
      at('a-run', 'a', 100, 'running'),
      at('b-run', 'b', 300, 'running'),
      at('c-new', 'c', 900),
      at('d-old', 'd', 50),
      at('a-idle', 'a', 200),
    ];
    expect(keys(groupActiveByProject(chats))).toEqual([
      ['b', ['b-run']],
      ['a', ['a-run', 'a-idle']],
      ['c', ['c-new']],
      ['d', ['d-old']],
    ]);
  });

  it('a project is as recent as its newest chat, idle rows included', () => {
    const chats = [at('a-run', 'a', 100, 'running'), at('b-run', 'b', 300, 'running'), at('a-idle', 'a', 500)];
    expect(groupActiveByProject(chats).map((g) => g.projectId)).toEqual(['a', 'b']);
  });

  it("keeps each chat's order inside its project (running first, then open tabs, then recent)", () => {
    const chats = [at('run', 'p', 10, 'running'), at('open-old', 'p', 1), at('recent', 'p', 50)];
    expect(keys(groupActiveByProject(chats))).toEqual([['p', ['run', 'open-old', 'recent']]]);
  });

  it('counts running chats per project; a terminal is never running', () => {
    const chats = [at('r1', 'p', 1, 'running'), at('r2', 'p', 2, 'running'), at('i', 'p', 3),
      chat({ key: 't', chatId: 't', projectId: 'p', harness: 'terminal', state: 'running' })];
    expect(groupActiveByProject(chats)[0].running).toBe(2);
  });

  it('a chat with no updatedAt (an open terminal) does not make its project recent; ties keep first appearance', () => {
    const chats = [at('x', 'x', undefined), at('y', 'y', undefined), at('z', 'z', 5)];
    expect(groupActiveByProject(chats).map((g) => g.projectId)).toEqual(['z', 'x', 'y']);
  });

  it('is empty for no chats', () => {
    expect(groupActiveByProject([])).toEqual([]);
  });
});

describe('isLiveChat / liveCount', () => {
  it('isLiveChat is true only for a running non-terminal chat', () => {
    expect(isLiveChat(chat({ key: 'a', chatId: 'a', state: 'running' }))).toBe(true);
    expect(isLiveChat(chat({ key: 'a', chatId: 'a', state: 'idle' }))).toBe(false);
    expect(isLiveChat(chat({ key: 'a', chatId: 'a', state: 'running', harness: 'terminal' }))).toBe(false);
  });

  it('liveCount counts the live chats', () => {
    expect(liveCount([])).toBe(0);
    expect(liveCount([
      chat({ key: 'a', chatId: 'a', state: 'running' }),
      chat({ key: 'b', chatId: 'b', state: 'running', harness: 'claude-code' }),
      chat({ key: 'c', chatId: 'c', state: 'running', harness: 'terminal' }),
      chat({ key: 'd', chatId: 'd', state: 'queued' }),
    ])).toBe(2);
  });
});

describe('isGeneralManagerChatIn (may a manager voice turn be sent here?)', () => {
  const projects = [
    { id: 'general', chats: [{ id: 'g1', agent: null }, { id: 'gm', agent: 'general-manager' }] },
    { id: 'fw-x', chats: [{ id: 'gm', agent: 'general-manager' }] },
  ];
  it('is true only for a General chat whose role is general-manager', () => {
    expect(isGeneralManagerChatIn(projects, 'gm')).toBe(true);
    expect(isGeneralManagerChatIn(projects, 'g1')).toBe(false);
    expect(isGeneralManagerChatIn(projects, 'nope')).toBe(false);
    expect(isGeneralManagerChatIn(projects, null)).toBe(false);
    expect(isGeneralManagerChatIn([{ id: 'fw-x', chats: [{ id: 'gm', agent: 'general-manager' }] }], 'gm')).toBe(false);
  });
});

describe('isGeneralChatIn (may a General voice turn be sent here?)', () => {
  const projects = [
    { id: 'general', chats: [{ id: 'g1', agent: null }, { id: 'gm', agent: 'general-manager' }, { id: 'coder', agent: 'coder' }] },
    { id: 'fw-x', chats: [{ id: 'w1', agent: null }] },
  ];
  it('is true for a General chat that is not Chief (another role is still General)', () => {
    expect(isGeneralChatIn(projects, 'g1')).toBe(true);
    expect(isGeneralChatIn(projects, 'coder')).toBe(true);
    expect(isGeneralChatIn(projects, 'gm')).toBe(false);
    expect(isGeneralChatIn(projects, 'w1')).toBe(false);
    expect(isGeneralChatIn(projects, null)).toBe(false);
  });
  it('is false on a list that has not loaded: never guess, or the turn could land in Chief', () => {
    expect(isGeneralChatIn([], 'g1')).toBe(false);
  });
});

describe('generalChatOf (where a General voice turn goes)', () => {
  const project = (chats: NavChat[]): NavProject => ({ id: 'general', name: 'General', kind: 'general', chats });
  it('is the most recently updated non-archived General chat that is not Chief, else null', () => {
    const g = (k: string, updatedAt: number, extra: Partial<NavChat> = {}) => chat({ key: k, chatId: k, projectId: 'general', updatedAt, ...extra });
    expect(generalChatOf([project([g('old', 1), g('new', 5), g('chief', 9, { agent: GENERAL_MANAGER_AGENT }), g('gone', 8, { archived: true })])])?.chatId).toBe('new');
    expect(generalChatOf([project([g('chief', 9, { agent: GENERAL_MANAGER_AGENT })])])).toBeNull();
    expect(generalChatOf([])).toBeNull();
  });
});

describe('managerChatOf (what "Ask manager" opens)', () => {
  const project = (chats: NavChat[]): NavProject => ({ id: 'general', name: 'General', kind: 'general', chats });
  it('is the most recently updated non-archived chat with the General Manager role, else null', () => {
    const gm = (k: string, updatedAt: number, archived = false) => chat({ key: k, chatId: k, agent: GENERAL_MANAGER_AGENT, updatedAt, archived });
    expect(managerChatOf([project([chat({ key: 'a', chatId: 'a', agent: 'coder', updatedAt: 9 })])])).toBeNull();
    expect(managerChatOf([project([gm('old', 1), gm('new', 5), gm('archived', 9, true)])])?.chatId).toBe('new');
  });
});

describe('matchChat (the ONE chat search: navigator and Ctrl+K)', () => {
  const uni = chat({ key: 'w/1', chatId: '1', projectId: 'w', title: 'UNI follow-up', preview: 'email the registrar' });

  it('every token must match the title, the preview or the project name -- across fields', () => {
    expect(matchChat('doct uni', uni, 'doctoral-master')).not.toBeNull();
    expect(matchChat('DOCT  Uni', uni, 'doctoral-master')).not.toBeNull();
    expect(matchChat('registrar', uni, 'doctoral-master')).not.toBeNull();
    // One token matching nothing fails the whole query.
    expect(matchChat('doct zebra', uni, 'doctoral-master')).toBeNull();
  });

  it('an empty or whitespace query matches every chat', () => {
    expect(matchChat('', uni, 'x')).not.toBeNull();
    expect(matchChat('   ', uni, 'x')).not.toBeNull();
  });

  it('flags a title that STARTS with a token -- the palette ranks those first', () => {
    expect(matchChat('doct uni', uni, 'doctoral-master')?.titlePrefix).toBe(true);
    expect(matchChat('follow', uni, 'doctoral-master')?.titlePrefix).toBe(false);
    expect(matchChat('doct', uni, 'doctoral-master')?.titlePrefix).toBe(false);
  });
});

describe('matchProjectName', () => {
  it('every token must be in the name; an empty query matches nothing', () => {
    expect(matchProjectName('doct mast', 'doctoral-master')).toBe(true);
    expect(matchProjectName('doct uni', 'doctoral-master')).toBe(false);
    expect(matchProjectName('', 'doctoral-master')).toBe(false);
  });
});

describe('filterProjects / projectsMatchingQuery search the project name', () => {
  const projects: NavProject[] = [
    { id: 'd', name: 'doctoral-master', kind: 'workspace', chats: [
      chat({ key: 'd/1', chatId: '1', projectId: 'd', title: 'UNI follow-up' }),
      chat({ key: 'd/2', chatId: '2', projectId: 'd', title: 'Thesis outline' }),
    ] },
    { id: 'o', name: 'other', kind: 'workspace', chats: [chat({ key: 'o/1', chatId: '1', projectId: 'o', title: 'UNI notes' })] },
  ];

  it('"doct uni" keeps only the UNI chat in doctoral-master', () => {
    expect(filterProjects(projects, 'all', 'doct uni', NO_OPEN).flatMap((p) => p.chats.map((c) => c.key))).toEqual(['d/1']);
  });

  it('a query naming only the project keeps all its chats and expands it', () => {
    expect(filterProjects(projects, 'all', 'doctoral', NO_OPEN).flatMap((p) => p.chats.map((c) => c.key))).toEqual(['d/1', 'd/2']);
    expect(projectsMatchingQuery(projects, 'doctoral')).toEqual(new Set(['d']));
  });
});

describe('searchChats (the Ctrl+K Chats group)', () => {
  const NOW = Date.parse('2026-10-01T12:00:00Z');
  const projects: NavProject[] = [
    { id: 'general', name: 'General', kind: 'general', chats: [
      chat({ key: 'general/g1', chatId: 'g1', projectId: 'general', title: 'Morning', updatedAt: NOW - 10 }),
      chat({ key: 'general/old', chatId: 'old', projectId: 'general', title: 'Unitary notes', updatedAt: NOW - 1e9 }),
    ] },
    { id: 'd', name: 'doctoral-master', kind: 'workspace', chats: [
      chat({ key: 'd/uni', chatId: 'uni', projectId: 'd', title: 'UNI follow-up', updatedAt: NOW - 1e8 }),
      chat({ key: 'd/sub', chatId: 'sub', projectId: 'd', title: 'Notes on unitary', updatedAt: NOW - 5 }),
      chat({ key: 'd/arch', chatId: 'arch', projectId: 'd', title: 'UNI archived', updatedAt: NOW, archived: true }),
      chat({ key: 'd/terminal:t', chatId: 't', projectId: 'd', title: 'uni shell', harness: 'terminal' }),
    ] },
  ];

  it('an empty query lists chats most recently used first, with their project name', () => {
    const r = searchChats(projects, '', 10);
    expect(r.map((x) => x.chat.key)).toEqual(['d/sub', 'general/g1', 'd/uni', 'general/old']);
    expect(r[0].projectName).toBe('doctoral-master');
  });

  it('never lists an archived chat or a terminal', () => {
    const keys = searchChats(projects, 'uni', 10).map((x) => x.chat.key);
    expect(keys).not.toContain('d/arch');
    expect(keys).not.toContain('d/terminal:t');
  });

  it('ranks title-prefix matches above substring ones, then by recency', () => {
    expect(searchChats(projects, 'uni', 10).map((x) => x.chat.key)).toEqual(['d/uni', 'general/old', 'd/sub']);
  });

  it('"doct uni" lands on the UNI chat first', () => {
    expect(searchChats(projects, 'doct uni', 10)[0].chat.key).toBe('d/uni');
  });

  it('caps the list at the limit', () => {
    expect(searchChats(projects, '', 2)).toHaveLength(2);
  });
});

// Findability (docs/plans/2026-11-06-chat-nav-findability.md): the Active group no
// longer takes chats OUT of their projects (D11 reversed); a project shows the chats
// that need you even while collapsed, caps its idle rows, and quiet projects fold.
describe('isAttention', () => {
  it('unread, running and error need you; idle and queued do not; a terminal never does', () => {
    const s = (state: NavChat['state'], harness: NavChat['harness'] = 'pi') => isAttention(chat({ key: 'k', chatId: 'k', state, harness }));
    expect([s('unread'), s('running'), s('error'), s('idle'), s('queued')]).toEqual([true, true, true, false, false]);
    expect(s('running', 'terminal')).toBe(false);
  });
});

describe('projectRows', () => {
  const idle = (n: number) => Array.from({ length: n }, (_, i) => chat({ key: `i${i}`, chatId: `i${i}` }));
  const none: ReadonlySet<string> = new Set();

  it('a collapsed project lists only its attention rows and the chat on screen, in list order', () => {
    const chats = [
      idle(1)[0],
      chat({ key: 'u', chatId: 'u', state: 'unread' }),
      chat({ key: 'sel', chatId: 'sel' }),
      chat({ key: 'r', chatId: 'r', state: 'running' }),
      chat({ key: 'q', chatId: 'q', state: 'queued' }),
    ];
    const out = projectRows(chats, { expanded: false, showAll: false, selectedKey: 'sel', openKeys: none });
    expect(out.rows.map((c) => c.key)).toEqual(['u', 'sel', 'r']);
    expect(out.hidden).toBe(0);
  });

  it('an expanded project shows its first NEWEST_SHOWN rows and counts the rest as hidden', () => {
    const out = projectRows(idle(8), { expanded: true, showAll: false, openKeys: none });
    expect(out.rows.map((c) => c.key)).toEqual(['i0', 'i1', 'i2', 'i3', 'i4']);
    expect(NEWEST_SHOWN).toBe(5);
    expect(out.hidden).toBe(3);
  });

  it('attention, selected and open rows past the cap are always shown, in place', () => {
    const chats = [
      ...idle(6),
      chat({ key: 'late-err', chatId: 'late-err', state: 'error' }),
      chat({ key: 'late-open', chatId: 'late-open' }),
      chat({ key: 'late-sel', chatId: 'late-sel' }),
    ];
    const out = projectRows(chats, { expanded: true, showAll: false, selectedKey: 'late-sel', openKeys: new Set(['late-open']) });
    expect(out.rows.map((c) => c.key)).toEqual(['i0', 'i1', 'i2', 'i3', 'i4', 'late-err', 'late-open', 'late-sel']);
    expect(out.hidden).toBe(1);
  });

  it('showAll lists every row; a short project hides nothing', () => {
    expect(projectRows(idle(8), { expanded: true, showAll: true, openKeys: none })).toEqual({ rows: idle(8), hidden: 0 });
    expect(projectRows(idle(3), { expanded: true, showAll: false, openKeys: none }).hidden).toBe(0);
  });
});

describe('isQuietProject', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const now = 100 * DAY;
  const project = (chats: NavChat[]): NavProject => ({ id: 'p1', name: 'one', kind: 'workspace', chats });
  const none: ReadonlySet<string> = new Set();

  it('quiet when no chat changed within QUIET_AFTER_MS and none needs you', () => {
    expect(QUIET_AFTER_MS).toBe(7 * DAY);
    expect(isQuietProject(project([chat({ key: 'a', chatId: 'a', updatedAt: now - 8 * DAY })]), now, none)).toBe(true);
    expect(isQuietProject(project([chat({ key: 'a', chatId: 'a', updatedAt: now - 6 * DAY })]), now, none)).toBe(false);
  });

  it('never folds the General Manager group: its + is where a new manager chat starts', () => {
    const old = [chat({ key: 'general/a', chatId: 'a', projectId: 'general', updatedAt: now - 30 * DAY })];
    expect(isQuietProject({ id: MANAGER_GROUP_ID, name: 'Chief', kind: 'general', chats: old }, now, none)).toBe(false);
  });

  it('never folds an agent group: its + is where the next chat of that agent starts', () => {
    const old = [chat({ key: 'general/a', chatId: 'a', projectId: 'general', updatedAt: now - 30 * DAY })];
    expect(isQuietProject({ id: 'designer', name: 'Designer', kind: 'agent', chats: old }, now, none)).toBe(false);
    expect(isQuietProject({ id: 'ws', name: 'Same chats', kind: 'workspace', chats: old }, now, none)).toBe(true);
  });

  it('an old chat that needs you, is open or is on screen keeps the project out of the fold', () => {
    expect(isQuietProject(project([chat({ key: 'a', chatId: 'a', updatedAt: now - 30 * DAY, state: 'unread' })]), now, none)).toBe(false);
    expect(isQuietProject(project([chat({ key: 'a', chatId: 'a', updatedAt: now - 30 * DAY })]), now, new Set(['a']))).toBe(false);
  });

  it('a project with no chats yet is new, not quiet; a live terminal is activity; archived chats do not count', () => {
    expect(isQuietProject(project([]), now, none)).toBe(false);
    const term = chat({ key: 't', chatId: 't', harness: 'terminal', terminal: { alive: true, color: null, activity: null as never } });
    expect(isQuietProject(project([term]), now, none)).toBe(false);
    const old = chat({ key: 'a', chatId: 'a', updatedAt: now - 30 * DAY });
    expect(isQuietProject(project([old, chat({ key: 'b', chatId: 'b', updatedAt: now, archived: true })]), now, none)).toBe(true);
  });
});

describe('attentionCounts', () => {
  it('counts unread, running and error across projects, archived excluded', () => {
    const projects: NavProject[] = [
      { id: 'p1', name: 'one', kind: 'workspace', chats: [
        chat({ key: 'a', chatId: 'a', state: 'unread' }),
        chat({ key: 'b', chatId: 'b', state: 'running' }),
        chat({ key: 'c', chatId: 'c', state: 'unread', archived: true }),
      ] },
      { id: 'p2', name: 'two', kind: 'workspace', chats: [
        chat({ key: 'd', chatId: 'd', projectId: 'p2', state: 'error' }),
        chat({ key: 'e', chatId: 'e', projectId: 'p2', state: 'queued' }),
      ] },
    ];
    expect(attentionCounts(projects)).toEqual({ unread: 1, running: 1, error: 1 });
  });
});

describe('orderProjects / moveInOrder / moveBefore (the owner fixed order)', () => {
  const p = (id: string): NavProject => ({ id, name: id, kind: id === 'general' ? 'general' : 'workspace', chats: [] });
  const list = ['general', 'a', 'b', 'c'].map(p);

  it('saved ids first in saved order, then the rest in list order; unknown saved ids are ignored', () => {
    expect(orderProjects(list, ['c', 'zz', 'a']).map((x) => x.id)).toEqual(['c', 'a', 'general', 'b']);
    expect(orderProjects(list, []).map((x) => x.id)).toEqual(['general', 'a', 'b', 'c']);
  });

  it('moveInOrder moves one id by delta within the current order; the ends are clamped', () => {
    expect(moveInOrder(['general', 'a', 'b'], 'b', -1)).toEqual(['general', 'b', 'a']);
    expect(moveInOrder(['general', 'a', 'b'], 'general', -1)).toEqual(['general', 'a', 'b']);
    expect(moveInOrder(['general', 'a', 'b'], 'a', 5)).toEqual(['general', 'b', 'a']);
  });

  it('moveBefore puts one id in front of another (drag and drop); null means last; onto itself changes nothing', () => {
    expect(moveBefore(['general', 'a', 'b', 'c'], 'c', 'a')).toEqual(['general', 'c', 'a', 'b']);
    expect(moveBefore(['general', 'a', 'b'], 'a', 'a')).toEqual(['general', 'a', 'b']);
    expect(moveBefore(['general', 'a', 'b'], 'general', null)).toEqual(['a', 'b', 'general']);
  });
});

describe('harnessName / chatIdentity (the header identity line, chat UX F)', () => {
  it('names each harness in words', () => {
    expect(harnessName('pi')).toBe('Pi');
    expect(harnessName('claude-code')).toBe('Claude Code');
    expect(harnessName('terminal')).toBe('Terminal');
  });
  it('is "<project> - <harness>"', () => {
    expect(chatIdentity('Anita', 'pi')).toBe('Anita - Pi');
    expect(chatIdentity('General', 'claude-code')).toBe('General - Claude Code');
  });
});

describe('EMPTY_CHAT_TITLE', () => {
  it('is the one name for a chat with no title and no first message', () => {
    expect(EMPTY_CHAT_TITLE).toBe('New chat');
  });
});

describe('disambiguatedTitles (duplicate titles in one project, chat UX F)', () => {
  const project = (id: string, chats: NavChat[]): NavProject => ({ id, name: id, kind: 'workspace', chats });
  const c = (chatId: string, title: string, harness: NavChat['harness'] = 'pi', projectId = 'p1') =>
    chat({ key: `${projectId}/${chatId}`, chatId, projectId, title, harness });

  it('leaves unique titles alone (absent from the map)', () => {
    const m = disambiguatedTitles([project('p1', [c('a', 'One'), c('b', 'Two')])]);
    expect(m.size).toBe(0);
  });

  it('names the harness when the duplicates run on different harnesses', () => {
    const m = disambiguatedTitles([project('p1', [c('a', 'In one short sentence', 'pi'), c('b', 'In one short sentence', 'claude-code')])]);
    expect(m.get('p1/a')).toBe('In one short sentence - Pi');
    expect(m.get('p1/b')).toBe('In one short sentence - Claude Code');
  });

  it('numbers same-harness duplicates by chat id, the first keeping its title', () => {
    // Listed newest first (as the server orders by activity); numbering follows the
    // id, so a reply in one chat never swaps the numbers.
    const m = disambiguatedTitles([project('p1', [c('chat-3', 'Plan', 'pi'), c('chat-1', 'Plan', 'pi'), c('chat-2', 'Plan', 'pi')])]);
    expect(m.has('p1/chat-1')).toBe(false);
    expect(m.get('p1/chat-2')).toBe('Plan (2)');
    expect(m.get('p1/chat-3')).toBe('Plan (3)');
  });

  it('numbers when only some of the duplicates differ in harness', () => {
    const m = disambiguatedTitles([project('p1', [c('a', 'Plan', 'pi'), c('b', 'Plan', 'pi'), c('c', 'Plan', 'claude-code')])]);
    expect([m.has('p1/a'), m.get('p1/b'), m.get('p1/c')]).toEqual([false, 'Plan (2)', 'Plan (3)']);
  });

  it('only compares within ONE project', () => {
    const m = disambiguatedTitles([project('p1', [c('a', 'Plan')]), project('p2', [c('b', 'Plan', 'pi', 'p2')])]);
    expect(m.size).toBe(0);
  });

  it('never renames terminals', () => {
    const m = disambiguatedTitles([project('p1', [c('t1', 'bash', 'terminal'), c('t2', 'bash', 'terminal')])]);
    expect(m.size).toBe(0);
  });
});

// Review finding H1 (2026-11-06): a reorder made among the projects ON SCREEN must
// not move the ones the owner cannot see (folded quiet ones, a search's misses).
describe('placeSubset', () => {
  it('writes the reordered visible ids back into the slots the visible ids held; hidden ids keep theirs', () => {
    expect(placeSubset(['general', 'q1', 'a', 'q2', 'b'], ['b', 'general', 'a'])).toEqual(['b', 'q1', 'general', 'q2', 'a']);
  });

  it('a visible id the full order lacks (a new project) goes last; an unchanged subset is a no-op', () => {
    expect(placeSubset(['a', 'q', 'b'], ['a', 'b'])).toEqual(['a', 'q', 'b']);
    expect(placeSubset(['a', 'q'], ['n', 'a'])).toEqual(['n', 'q', 'a']);
  });
});

// The panel's clock ticks while ANYTHING runs: a chat turn or a terminal command
// (owner, 2026-11-06: a running terminal shows its elapsed time like a chat).
describe('anythingRunning', () => {
  it('true for a running chat row or a running terminal, false otherwise', () => {
    const idleTerm = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null } as const;
    expect(anythingRunning({}, {})).toBe(false);
    expect(anythingRunning({ 'w/c': { state: 'unread' } }, { t1: idleTerm })).toBe(false);
    expect(anythingRunning({ 'w/c': { state: 'running' } }, {})).toBe(true);
    expect(anythingRunning({}, { t1: { ...idleTerm, status: 'running', commandStartedAt: 1 } })).toBe(true);
  });
});
