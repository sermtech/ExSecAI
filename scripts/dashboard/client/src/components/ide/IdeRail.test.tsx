// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import IdeRail from './IdeRail';
import { terminalRailStatus, editorRailStatus, explorerRailStatus } from './ide-layout';

afterEach(cleanup);

const term = (id: string | null) => ({ alive: id !== null });

describe('IdeRail', () => {
  it('badges each icon with its count and spells the state out for a screen reader', () => {
    render(
      <IdeRail
        side="left"
        items={[
          { kind: 'terminals', status: terminalRailStatus([term('a'), term('b'), term(null)]), onClick: () => {} },
          { kind: 'editors', status: editorRailStatus([{ isDirty: false }, { isDirty: true }]), onClick: () => {} },
        ]}
      />,
    );
    const terminals = screen.getByRole('button', { name: '3 terminals, 1 stopped' });
    const editors = screen.getByRole('button', { name: '2 open editors, 1 unsaved' });
    expect(terminals.textContent).toContain('3');
    expect(editors.textContent).toContain('2');
  });

  it('colours the badge by tone, so running, attention and connecting differ', () => {
    render(
      <IdeRail
        side="left"
        items={[
          { kind: 'terminals', status: terminalRailStatus([term('a')]), onClick: () => {} },
          { kind: 'editors', status: editorRailStatus([{ isDirty: true }]), onClick: () => {} },
        ]}
      />,
    );
    const running = screen.getByTestId('ide-rail-badge-terminals');
    const attention = screen.getByTestId('ide-rail-badge-editors');
    expect(running.dataset.tone).toBe('running');
    expect(attention.dataset.tone).toBe('attention');
  });

  it('draws no badge for a section with nothing in it', () => {
    render(
      <IdeRail
        side="right"
        items={[{ kind: 'explorer', status: explorerRailStatus(), onClick: () => {} }]}
      />,
    );
    expect(screen.getByRole('button', { name: 'Explorer' })).toBeTruthy();
    expect(screen.queryByTestId('ide-rail-badge-explorer')).toBeNull();
  });

  it('is the way back: clicking an icon calls its handler', () => {
    const onClick = vi.fn();
    render(
      <IdeRail
        side="left"
        items={[{ kind: 'terminals', status: terminalRailStatus([term('a')]), onClick }]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '1 terminal, shell running' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('marks which edge it belongs to so the active indicator can face inward', () => {
    render(
      <IdeRail side="right" items={[{ kind: 'explorer', status: explorerRailStatus(), onClick: () => {} }]} />,
    );
    expect(screen.getByTestId('ide-rail').dataset.side).toBe('right');
  });
});
