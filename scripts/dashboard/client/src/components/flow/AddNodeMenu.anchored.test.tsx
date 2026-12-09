// @vitest-environment jsdom
/**
 * The node creator opened from one output port (spec E2/E3: the "+", a connection
 * dropped on empty canvas, an edge's "+"). Same panel, items and asked settings as
 * every other door; the difference is that `onAdd` also receives the port, and a
 * Note (which takes no connections) is absent.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

import AddNodeMenu from './AddNodeMenu';
import { CATALOG } from '../../lib/node-catalog.fixture';

vi.mock('../../hooks/useAutomations', () => ({
  useAutomationFiles: () => ({ data: [] }),
}));
afterEach(cleanup);

const FROM = { nodeId: 'gate', sourceHandle: 'out-main-1' };
const validateId = (id: string) => (id.trim().length === 0 ? 'Name the node.' : null);

function renderAnchored(over: Partial<React.ComponentProps<typeof AddNodeMenu>> = {}) {
  const onAdd = vi.fn();
  const onDismiss = vi.fn();
  render(
    <AddNodeMenu
      wireFrom={FROM}
      catalog={CATALOG}
      harnesses={['pi']}
      codeOnly={['legacy']}
      validateId={validateId}
      onAdd={onAdd}
      onDismiss={onDismiss}
      {...over}
    />,
  );
  return { onAdd, onDismiss };
}

describe('AddNodeMenu anchored and wired', () => {
  it('opens the palette without a toolbar button, saying where the node will be wired from', () => {
    renderAnchored();
    expect(screen.queryByRole('button', { name: 'Add node' })).toBeNull();
    expect(screen.getByRole('dialog').textContent).toContain('After gate');
    expect(screen.getByRole('menuitem', { name: 'Merge' })).toBeTruthy();
  });

  it('does not offer a Note, which takes no connections', () => {
    renderAnchored();
    expect(screen.queryByRole('menuitem', { name: /Note/ })).toBeNull();
  });

  it('hands the request AND the port to onAdd', () => {
    const { onAdd } = renderAnchored();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Merge' }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'join' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAdd).toHaveBeenCalledWith({ kind: 'merge', id: 'join' }, FROM);
  });

  it('a From code placement is wired too', () => {
    const { onAdd } = renderAnchored();
    fireEvent.click(screen.getByRole('menuitem', { name: 'step' }));
    expect(onAdd).toHaveBeenCalledWith({ kind: 'from-code', id: 'legacy', nodeKind: 'step' }, FROM);
  });

  it('still asks for required settings (an agent step needs its prompt) before Add is possible', () => {
    const { onAdd } = renderAnchored();
    fireEvent.click(screen.getByRole('menuitem', { name: /Agent/ }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'ask' } });
    expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('prompt'), { target: { value: 'do it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAdd).toHaveBeenCalledWith({ kind: 'agent', id: 'ask', harness: 'pi', prompt: 'do it' }, FROM);
  });

  it('shows the page refusal where the menu is', () => {
    renderAnchored({ error: 'A node cannot connect to itself.' });
    expect(screen.getByRole('alert').textContent).toContain('cannot connect to itself');
  });

  it('Escape, Cancel and a click outside all dismiss', () => {
    const a = renderAnchored();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(a.onDismiss).toHaveBeenCalledTimes(1);
    cleanup();
    const b = renderAnchored();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Merge' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(b.onDismiss).toHaveBeenCalledTimes(1);
    cleanup();
    const c = renderAnchored();
    fireEvent.click(document.querySelector('.fixed.inset-0')!);
    expect(c.onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe('AddNodeMenu anchored on an edge (canvas slice 4)', () => {
  it('says the node goes BETWEEN the two ends, still hands onAdd the source port, and offers no Note', () => {
    const { onAdd } = renderAnchored({ insertBefore: 'body' });
    expect(screen.getByRole('dialog').textContent).toContain('Between gate and body');
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('insert a node between gate and body');
    expect(screen.queryByRole('menuitem', { name: /Note/ })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Merge' }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'join' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAdd).toHaveBeenCalledWith({ kind: 'merge', id: 'join' }, FROM);
  });
});

/* The canvas control rail's "+", the toolbar's Add node and Tab: no port. */
describe('AddNodeMenu opened with no port (rail "+", toolbar, Tab)', () => {
  it('says where the toolbar would wire it, offers a Note, and hands onAdd no port', () => {
    const { onAdd } = renderAnchored({ wireFrom: undefined, attachTo: 'gate' });
    expect(screen.getByRole('dialog', { name: 'add a node' }).textContent).toContain('After gate');
    expect(screen.getByRole('menuitem', { name: /Note/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Merge' }));
    fireEvent.change(screen.getByLabelText('new node id'), { target: { value: 'join' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAdd).toHaveBeenCalledWith({ kind: 'merge', id: 'join' });
  });
});
