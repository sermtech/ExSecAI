// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import IdeProjectTabs from './IdeProjectTabs';
import type { Workspace } from '../../lib/types/workspace';

afterEach(cleanup);

const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);
const ws = { id: 'w1', name: 'CHURCH work', directory: 'E:/x', color: '#f00' } as Workspace;

describe('IdeProjectTabs', () => {
  it('tabs are 44px on a finger with a square WebKit hit layer, and the strip grows around them', () => {
    render(<IdeProjectTabs workspaces={[ws]} activeId="w1" onSelect={() => {}} onNewProject={() => {}} />);
    const tab = screen.getByRole('tab', { name: /CHURCH work/ });
    expect(cls(tab)).toEqual(expect.arrayContaining(['coarse:min-h-11', 'relative', 'before:absolute', 'before:-inset-px']));
    const strip = screen.getByRole('tablist', { name: 'Projects' }).parentElement!;
    expect(cls(strip)).toContain('coarse:h-auto');
    expect(cls(strip)).not.toContain('coarse:h-11');
  });
});
