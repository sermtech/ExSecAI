// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const captures = vi.hoisted(() => ({ data: [] as unknown[] }));
vi.mock('../../hooks/useCaptures', () => ({ useCaptures: () => ({ data: captures.data }) }));
vi.mock('../../hooks/useNow', () => ({ useNow: () => Date.parse('2026-10-20T10:01:05Z') }));

import CaptureRecIndicator from './CaptureRecIndicator';

afterEach(() => { cleanup(); captures.data = []; });

const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);
const live = { id: 'c1', live: true, deviceName: 'Desk PC', startedAtMs: Date.parse('2026-10-20T10:00:00Z'), lagMs: 0 };

function mount(level?: number | null) {
  render(<MemoryRouter><CaptureRecIndicator level={level} /></MemoryRouter>);
}

describe('CaptureRecIndicator', () => {
  it('renders nothing while no capture is live', () => {
    mount();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('links to /captures and names the recording device', () => {
    captures.data = [live];
    mount();
    const link = screen.getByRole('link');
    expect(link.getAttribute('href')).toBe('/captures');
    expect(link.getAttribute('title')).toContain('Recording on Desk PC');
  });

  it('uses the err token, is 44px tall on a finger, and owns a square WebKit hit layer', () => {
    captures.data = [live];
    mount(0.5);
    const c = cls(screen.getByRole('link'));
    expect(c).toEqual(expect.arrayContaining(['text-err', 'border-err/40', 'bg-err/10', 'coarse:min-h-11', 'relative', 'before:absolute', 'before:-inset-px']));
    expect(c.some(k => k.includes('var(--status-error)'))).toBe(false);
  });

  it('is the dot only below sm, and still names the device and the elapsed time', () => {
    captures.data = [live];
    mount();
    const link = screen.getByRole('link', { name: 'Recording on Desk PC, 1m' });
    expect(cls(link)).toEqual(expect.arrayContaining(['coarse:min-w-11', 'justify-center']));
    expect(cls(screen.getByText('1m'))).toEqual(expect.arrayContaining(['hidden', 'sm:inline']));
    expect(link.getAttribute('title')).toContain('(1m)');
  });
});
