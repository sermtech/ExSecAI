// @vitest-environment jsdom
/**
 * `AddNodeMenu` is presentation over a REQUEST -- it never touches a graph
 * itself, so what matters here is that it collects exactly the fields
 * `lib/graph-edit.ts` needs, refuses to submit a bad id or an empty prompt
 * before "Add" is even clickable, and disables the Agent step item when the
 * automation declares no `agent:<harness>` for it to use (the E2 spec
 * correction: an undeclared harness is refused by the loader at run time, so
 * this menu must never be able to produce one).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

import AddNodeMenu from './AddNodeMenu';
import { CATALOG } from '../../lib/node-catalog.fixture';
import type { NodeCatalog } from '../../lib/types';
// The REAL generated catalog (`?raw`: see lib/flow-graph.test.ts for why not node:fs).
import REAL_CATALOG_SOURCE from '../../../../../automation/schema/node-catalog.json?raw';

// The path picker's file listing: only a rendered path box with an automation asks for it.
const FILES: Record<string, { path: string }[]> = {
  rules: [{ path: 'rules/voice.md' }],
  templates: [{ path: 'templates/reply.md' }],
  data: [{ path: 'data/people.csv' }],
};
vi.mock('../../hooks/useAutomations', () => ({
  useAutomationFiles: (_name: string | null, dir: string) => ({ data: FILES[dir] ?? [] }),
}));

afterEach(cleanup);

const validateId = (id: string) => (id.trim().length === 0 ? 'Name the node.' : id === 'taken' ? 'already used' : null);

describe('Merge / Note', () => {
  it('opens an inline id field and submits {kind, id}', () => {
    const onAdd = vi.fn();
    render(<AddNodeMenu onDismiss={vi.fn()} harnesses={[]} codeOnly={[]} validateId={validateId} onAdd={onAdd} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /Merge/ }));

    const idInput = screen.getByLabelText('new node id');
    fireEvent.change(idInput, { target: { value: 'combine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(onAdd).toHaveBeenCalledWith({ kind: 'merge', id: 'combine' });
  });

  it('refuses to submit a bad id, and the reason is shown', () => {
    const onAdd = vi.fn();
    render(<AddNodeMenu onDismiss={vi.fn()} harnesses={[]} codeOnly={[]} validateId={validateId} onAdd={onAdd} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /Note/ }));

    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'taken' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByText('already used')).toBeTruthy();
  });

  it('says nothing in red before anything is typed, and names the problem once Enter is pressed (BUILD-31)', () => {
    render(<AddNodeMenu onDismiss={vi.fn()} harnesses={[]} codeOnly={[]} validateId={validateId} onAdd={vi.fn()} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /Merge/ }));
    expect(screen.queryByText('Name the node.')).toBeNull();
    // The Add button still says why it is unavailable.
    expect(screen.getByRole('button', { name: 'Add' }).getAttribute('title')).toBe('Name the node.');
    fireEvent.keyDown(screen.getByLabelText('new node id'), { key: 'Enter' });
    expect(screen.getByText('Name the node.')).toBeTruthy();
  });

  it('Cancel closes the form without adding anything', () => {
    const onAdd = vi.fn();
    render(<AddNodeMenu onDismiss={vi.fn()} harnesses={[]} codeOnly={[]} validateId={validateId} onAdd={onAdd} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /Merge/ }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'combine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByLabelText('new node id')).toBeNull();
    expect(onAdd).not.toHaveBeenCalled();
  });
});

describe('the node creator panel (canvas slice 5, n8n)', () => {
  const real = JSON.parse(REAL_CATALOG_SOURCE) as NodeCatalog;
  const items = () => screen.getAllByRole('menuitem').map((b) => b.getAttribute('aria-label'));
  const panel = (catalog: NodeCatalog = CATALOG) =>
    render(<AddNodeMenu onDismiss={vi.fn()} catalog={catalog} harnesses={['pi']} codeOnly={[]} validateId={validateId} onAdd={vi.fn()} />);

  it('is a full-height panel on the right with a focused search box, and the form opens INSIDE it', () => {
    panel();
    const box = screen.getByRole('dialog');
    // jsdom has no layout, so this pins the mechanism (pinned to the right edge, full height), not the pixels.
    expect(box.className).toMatch(/\binset-y-0\b/);
    expect(box.className).toMatch(/\bright-0\b/);
    expect(document.activeElement).toBe(screen.getByLabelText('search nodes'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Merge' }));
    expect(box.contains(screen.getByLabelText('new node id'))).toBe(true);
  });

  it('every item shows an icon, its title and a one-line description', () => {
    panel();
    for (const label of ['Google', 'If', 'Write with AI', 'Merge', 'Note']) {
      const item = screen.getByRole('menuitem', { name: label });
      expect(item.querySelector('svg')).toBeTruthy();
      expect(item.querySelector('[data-item-description]')?.textContent?.length).toBeGreaterThan(0);
    }
    expect(screen.getByRole('menuitem', { name: 'Google' }).textContent).toContain('Google description');
  });

  it('search filters every group at once, by title or description, and says so when nothing matches', () => {
    panel();
    const search = screen.getByLabelText('search nodes');
    fireEvent.change(search, { target: { value: 'with ai' } });
    expect(items()).toEqual(['Write with AI', 'Decide with AI']);
    expect(screen.queryByText(/^(Read|Logic|Think)$/)).toBeNull();
    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(screen.queryAllByRole('menuitem')).toHaveLength(0);
    expect(screen.getByText('No node matches "zzz".')).toBeTruthy();
  });

  it('Enter in the search box picks the first match', () => {
    panel();
    const search = screen.getByLabelText('search nodes');
    fireEvent.change(search, { target: { value: 'decide' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(screen.getByLabelText('choices')).toBeTruthy();
  });

  it('a group with many items is one drill-in row; Back returns; search still reaches inside it', () => {
    panel(real);
    expect(screen.queryByRole('menuitem', { name: 'If' })).toBeNull();
    const logic = screen.getByRole('menuitem', { name: 'Logic' });
    expect(logic.textContent).toMatch(/Set fields, If, Filter and \d+ more/);
    // A small group stays open at the top level.
    expect(screen.getByRole('menuitem', { name: 'File' })).toBeTruthy();
    fireEvent.click(logic);
    expect(screen.getByRole('menuitem', { name: 'If' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'File' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('menuitem', { name: 'File' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('search nodes'), { target: { value: 'for each' } });
    expect(items()).toEqual(['For each']);
  });
});

describe('Agent step', () => {
  it('is disabled with a reason when no agent harness is installed', () => {
    render(<AddNodeMenu onDismiss={vi.fn()} harnesses={[]} codeOnly={[]} validateId={validateId} onAdd={vi.fn()} />);
    const item = screen.getByRole('menuitem', { name: /Agent step/ }) as HTMLButtonElement;
    expect(item.disabled).toBe(true);
    expect(item.title).toContain('No agent harness is installed');
  });

  it('offers exactly the harnesses it was given (the installed ones), and needs a non-empty prompt too', () => {
    const onAdd = vi.fn();
    render(<AddNodeMenu onDismiss={vi.fn()} harnesses={['pi', 'claude-code']} codeOnly={[]} validateId={validateId} onAdd={onAdd} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /Agent step/ }));

    const select = screen.getByLabelText('harness') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['pi', 'claude-code']);

    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'ask' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAdd).not.toHaveBeenCalled(); // no prompt yet

    fireEvent.change(screen.getByLabelText('prompt'), { target: { value: 'Summarise.' } });
    fireEvent.change(select, { target: { value: 'claude-code' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(onAdd).toHaveBeenCalledWith({ kind: 'agent', id: 'ask', harness: 'claude-code', prompt: 'Summarise.' });
  });
});

describe('From code', () => {
  it('offers each body id with no node as step or branch, submitting immediately', () => {
    const onAdd = vi.fn();
    render(<AddNodeMenu onDismiss={vi.fn()} harnesses={[]} codeOnly={['three']} validateId={validateId} onAdd={onAdd} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'branch' }));
    expect(onAdd).toHaveBeenCalledWith({ kind: 'from-code', id: 'three', nodeKind: 'branch' });
  });

  it('hides the whole section, with no developer jargon, when there is nothing to offer', () => {
    render(<AddNodeMenu onDismiss={vi.fn()} harnesses={[]} codeOnly={[]} validateId={validateId} onAdd={vi.fn()} />);
    expect(screen.queryByText(/bodies\.ts/)).toBeNull();
    expect(screen.queryByText('From code')).toBeNull();
  });

  it('names its section in plain words when there is something to offer', () => {
    render(<AddNodeMenu onDismiss={vi.fn()} harnesses={[]} codeOnly={['three']} validateId={validateId} onAdd={vi.fn()} />);
    expect(screen.getByText('From code')).toBeTruthy();
  });
});

describe('typed palette (REAL catalog): every required setting the starter leaves blank is asked', () => {
  const real = JSON.parse(REAL_CATALOG_SOURCE) as NodeCatalog;
  const menu = (onAdd = vi.fn()) => {
    render(<AddNodeMenu onDismiss={vi.fn()} catalog={real} harnesses={['pi']} codeOnly={[]} validateId={validateId} onAdd={onAdd} />);
    return onAdd;
  };

  it('file asks for its path, and will not add without one', () => {
    const onAdd = menu();
    fireEvent.click(screen.getByRole('menuitem', { name: /^File$/ }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'rules-in' } });
    expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('path'), { target: { value: 'rules/voice.md' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAdd).toHaveBeenCalledWith({ kind: 'typed', type: 'file', id: 'rules-in', settings: { path: 'rules/voice.md' } });
  });

  it('notify asks for its text', () => {
    const onAdd = menu();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Notify me$/ }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'ping' } });
    fireEvent.change(screen.getByLabelText('text'), { target: { value: 'Done: {{ trigger }}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAdd).toHaveBeenCalledWith({ kind: 'typed', type: 'notify', id: 'ping', settings: { text: 'Done: {{ trigger }}' } });
  });
});

describe('a path setting suggests the files of its automation and still allows typing', () => {
  const real = JSON.parse(REAL_CATALOG_SOURCE) as NodeCatalog;

  it('file.path is offered rules, templates and data files; a typed path not in the list is accepted', () => {
    const onAdd = vi.fn();
    render(<AddNodeMenu onDismiss={vi.fn()} catalog={real} automation="inbox" harnesses={['pi']} codeOnly={[]} validateId={validateId} onAdd={onAdd} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /^File$/ }));
    const path = screen.getByLabelText('path') as HTMLInputElement;
    const list = document.getElementById(path.getAttribute('list') as string) as HTMLDataListElement;
    expect([...list.options].map((o) => o.value)).toEqual(['rules/voice.md', 'templates/reply.md', 'data/people.csv']);

    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'f' } });
    fireEvent.change(path, { target: { value: 'somewhere/new.md' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAdd).toHaveBeenCalledWith({ kind: 'typed', type: 'file', id: 'f', settings: { path: 'somewhere/new.md' } });
  });

  it('without an automation the box is plain text, and a non-path setting never gets a list', () => {
    render(<AddNodeMenu onDismiss={vi.fn()} catalog={real} harnesses={['pi']} codeOnly={[]} validateId={validateId} onAdd={vi.fn()} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /^File$/ }));
    expect(screen.getByLabelText('path').getAttribute('list')).toBeNull();
  });

  it('notify text is not a path: no list even with an automation', () => {
    render(<AddNodeMenu onDismiss={vi.fn()} catalog={real} automation="inbox" harnesses={['pi']} codeOnly={[]} validateId={validateId} onAdd={vi.fn()} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /^Notify me$/ }));
    expect(screen.getByLabelText('text').getAttribute('list')).toBeNull();
  });
});

describe('a required conditions setting is asked for in the add flow', () => {
  const real = JSON.parse(REAL_CATALOG_SOURCE) as NodeCatalog;
  const emptyIf: NodeCatalog = {
    ...CATALOG,
    types: CATALOG.types.map((t) => (t.type === 'if'
      ? { ...t, starter: { ...t.starter, config: { combinator: 'and', conditions: [{ left: '', op: 'exists' }] } } }
      : t)),
  };
  const menuWith = (catalog: NodeCatalog) => {
    const onAdd = vi.fn();
    render(<AddNodeMenu onDismiss={vi.fn()} catalog={catalog} harnesses={['pi']} codeOnly={[]} validateId={validateId} onAdd={onAdd} />);
    // The REAL catalog's Logic group is big enough to drill into; the fixture's is not.
    if (catalog.types.filter((t) => t.group === 'logic').length > 4) fireEvent.click(screen.getByRole('menuitem', { name: 'Logic' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^If$/ }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'gate' } });
    return onAdd;
  };
  const add = () => screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement;

  it.each([['the REAL catalog', () => real], ['a fixture whose starter leaves the test empty', () => emptyIf]])(
    'if (%s): will not add until the condition has a left side and an operator, then sends the rows',
    (_name, get) => {
      const onAdd = menuWith(get());
      expect(add().disabled).toBe(true);
      expect(screen.getByLabelText('conditions 1 left')).toBeTruthy();

      fireEvent.change(screen.getByLabelText('conditions 1 left'), { target: { value: '{{ trigger.subject }}' } });
      expect(add().disabled).toBe(true); // no operator yet
      fireEvent.change(screen.getByLabelText('conditions 1 operator'), { target: { value: 'exists' } });
      expect(add().disabled).toBe(false);

      fireEvent.click(add());
      expect(onAdd).toHaveBeenCalledWith({
        kind: 'typed', type: 'if', id: 'gate', settings: { conditions: [{ left: '{{ trigger.subject }}', op: 'exists' }] },
      });
    },
  );

  it('an operator that needs a value refuses a blank one and explains', () => {
    const onAdd = menuWith(emptyIf);
    fireEvent.change(screen.getByLabelText('conditions 1 left'), { target: { value: '{{ trigger.n }}' } });
    fireEvent.change(screen.getByLabelText('conditions 1 operator'), { target: { value: 'equals' } });
    expect(add().disabled).toBe(true);
    expect(screen.getByText(/needs a value to compare with/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('conditions 1 right'), { target: { value: 'yes' } });
    fireEvent.click(add());
    expect(onAdd).toHaveBeenCalledWith({
      kind: 'typed', type: 'if', id: 'gate', settings: { conditions: [{ left: '{{ trigger.n }}', op: 'equals', right: 'yes' }] },
    });
  });

  it('a starter that already tests something is not asked (no editor)', () => {
    menuWith(CATALOG);
    expect(screen.queryByLabelText('conditions 1 left')).toBeNull();
  });
});

describe('typed palette (catalog)', () => {
  const menu = (onAdd = vi.fn(), harnesses: string[] = ['pi']) => {
    render(<AddNodeMenu onDismiss={vi.fn()} catalog={CATALOG} harnesses={harnesses} codeOnly={[]} validateId={validateId} onAdd={onAdd} />);
    return onAdd;
  };

  it('lists catalog types under Read / Logic / Think / Act / Report, in that order, beside Merge and Note', () => {
    menu();
    const headings = screen.getAllByText(/^(Read|Logic|Think|Act|Report|From code)$/).map((e) => e.textContent);
    expect(headings).toEqual(['Read', 'Logic', 'Think', 'Act', 'Report']);
    for (const label of ['Google', 'If', 'Filter', 'For each', 'Write with AI', 'Decide with AI', 'Agent step', 'Notify']) {
      expect(screen.getByRole('menuitem', { name: new RegExp(`^${label}$`) })).toBeTruthy();
    }
    expect(screen.getByRole('menuitem', { name: /Merge/ })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Note/ })).toBeTruthy();
    // ONE agent item: the catalog's, not the hard-wired one as well.
    expect(screen.getAllByRole('menuitem', { name: /Agent step/ })).toHaveLength(1);
  });

  it('a type whose starter supplies everything asks only for an id', () => {
    const onAdd = menu();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Google$/ }));
    expect(screen.queryByLabelText('prompt')).toBeNull();
    expect(screen.queryByLabelText('choices')).toBeNull();
    expect(screen.queryByLabelText('harness')).toBeNull();

    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'inbox' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAdd).toHaveBeenCalledWith({ kind: 'typed', type: 'google', id: 'inbox' });
  });

  it('write asks for a prompt and will not add without one', () => {
    const onAdd = menu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Write with AI/ }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'draft' } });
    expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Prompt is required.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('prompt'), { target: { value: 'Summarise {{ inbox }}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAdd).toHaveBeenCalledWith({ kind: 'typed', type: 'write', id: 'draft', settings: { prompt: 'Summarise {{ inbox }}' } });
  });

  it('decide asks for a prompt AND at least two choices', () => {
    const onAdd = menu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Decide with AI/ }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'pick' } });
    fireEvent.change(screen.getByLabelText('prompt'), { target: { value: 'Is it urgent?' } });

    fireEvent.change(screen.getByLabelText('choices'), { target: { value: 'urgent' } });
    expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('List at least two choices, separated by commas.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('choices'), { target: { value: 'urgent, later ,, skip' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAdd).toHaveBeenCalledWith({
      kind: 'typed', type: 'decide', id: 'pick', settings: { prompt: 'Is it urgent?' }, choices: ['urgent', 'later', 'skip'],
    });
  });

  it('the catalog agent asks for harness and prompt, and emits the same request as the legacy item', () => {
    const onAdd = menu(vi.fn(), ['pi', 'claude-code']);
    fireEvent.click(screen.getByRole('menuitem', { name: /Agent step/ }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'ask' } });
    fireEvent.change(screen.getByLabelText('prompt'), { target: { value: 'Read it.' } });
    fireEvent.change(screen.getByLabelText('harness'), { target: { value: 'claude-code' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAdd).toHaveBeenCalledWith({ kind: 'agent', id: 'ask', harness: 'claude-code', prompt: 'Read it.' });
  });

  it('the catalog agent is disabled with a reason when no harness is installed, and the other types are not', () => {
    menu(vi.fn(), []);
    const agent = screen.getByRole('menuitem', { name: /Agent step/ }) as HTMLButtonElement;
    expect(agent.disabled).toBe(true);
    expect(agent.title).toContain('No agent harness is installed');
    expect((screen.getByRole('menuitem', { name: /^Google$/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('refuses a bad id before Add is clickable, for a typed node too', () => {
    const onAdd = menu();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Google$/ }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'taken' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByText('already used')).toBeTruthy();
  });

  it('Cancel drops the typed prompt and choices instead of carrying them into the next add', () => {
    const onAdd = menu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Write with AI/ }));
    fireEvent.change(screen.getByLabelText('prompt'), { target: { value: 'leftover' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Write with AI/ }));
    expect((screen.getByLabelText('prompt') as HTMLInputElement).value).toBe('');
    expect(onAdd).not.toHaveBeenCalled();
  });
});

describe('the panel opened with no port says where the node will attach', () => {
  it('shows "After <id>" when the page names a node', () => {
    render(<AddNodeMenu onDismiss={vi.fn()} harnesses={[]} codeOnly={[]} validateId={validateId} onAdd={vi.fn()} attachTo="x" />);
    expect(screen.getByText('After x')).toBeTruthy();
    expect(screen.queryByText(/Not connected/)).toBeNull();
  });

  it('warns "Not connected" when the page has no default port', () => {
    render(<AddNodeMenu onDismiss={vi.fn()} harnesses={[]} codeOnly={[]} validateId={validateId} onAdd={vi.fn()} attachTo={null} />);
    expect(screen.getByText('Not connected -- connect it before saving')).toBeTruthy();
    expect(screen.queryByText(/^After /)).toBeNull();
  });

  it('shows no hint at all when the prop is not provided', () => {
    render(<AddNodeMenu onDismiss={vi.fn()} harnesses={[]} codeOnly={[]} validateId={validateId} onAdd={vi.fn()} />);
    expect(screen.queryByText(/Not connected/)).toBeNull();
    expect(screen.queryByText(/^After /)).toBeNull();
  });
});

// Fix round 1, finding 10: focus went to the page body on close (feeding the Tab
// trap of finding 1), and the items announced as a menu answered no arrow key.
describe('keyboard and focus', () => {
  it('gives focus back to whatever opened the panel when it closes', () => {
    const view = (open: boolean) => (
      <>
        <button type="button">opener</button>
        {open && <AddNodeMenu onDismiss={vi.fn()} harnesses={[]} codeOnly={[]} validateId={validateId} onAdd={vi.fn()} />}
      </>
    );
    const { rerender } = render(view(false));
    const opener = screen.getByRole('button', { name: 'opener' });
    opener.focus();
    rerender(view(true));
    expect(document.activeElement).toBe(screen.getByLabelText('search nodes'));
    rerender(view(false));
    expect(document.activeElement).toBe(opener);
  });

  it('ArrowDown from the search box walks the items, ArrowUp walks back, and both wrap', () => {
    render(<AddNodeMenu onDismiss={vi.fn()} harnesses={[]} codeOnly={[]} validateId={validateId} onAdd={vi.fn()} />);
    const items = screen.getAllByRole('menuitem').filter((el) => !(el as HTMLButtonElement).disabled);
    expect(items.length).toBeGreaterThan(1);
    fireEvent.keyDown(screen.getByLabelText('search nodes'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1], { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0], { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[items.length - 1]);
  });
});
