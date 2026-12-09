// @vitest-environment jsdom
/**
 * The node menu a right-click opens on desktop and a touch-and-hold opens on a
 * phone (C-318). Same four actions either way; rows are 44px on a finger.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import NodeActionsMenu from './NodeActionsMenu';

afterEach(() => cleanup());

function setup() {
  const props = {
    x: 10, y: 10, nodeId: 'n1', nodeName: 'ORG',
    onSetPath: vi.fn(), onFocus: vi.fn(), onFindSimilar: vi.fn(), onClose: vi.fn(),
  };
  render(<NodeActionsMenu {...props} />);
  return props;
}

describe('NodeActionsMenu', () => {
  it('offers the four node actions, each 44px on touch', () => {
    setup();
    for (const name of ['Set path start', 'Focus here', 'Find similar', 'Copy name']) {
      const item = screen.getByRole('menuitem', { name });
      expect(item.className).toContain('coarse:min-h-11');
    }
  });

  it('routes each action and closes', () => {
    const p = setup();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Set path start' }));
    expect(p.onSetPath).toHaveBeenCalledWith('n1', 'ORG');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Focus here' }));
    expect(p.onFocus).toHaveBeenCalledWith('n1');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Find similar' }));
    expect(p.onFindSimilar).toHaveBeenCalledWith('ORG');
    expect(p.onClose).toHaveBeenCalledTimes(3);
  });

  it('Copy name puts the name on the clipboard', () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const p = setup();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy name' }));
    expect(writeText).toHaveBeenCalledWith('ORG');
    expect(p.onClose).toHaveBeenCalled();
  });
});
