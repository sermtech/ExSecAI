// @vitest-environment jsdom
/**
 * Calm redesign (D-057): a live capture says "Recording" beside a STILL dot. The
 * header's Rec lamp is the one pulsing live signal per view; the card's dot used
 * to pulse as well.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

vi.mock('../../hooks/useCaptures', () => ({
  useCaptureNotes: () => ({ data: undefined }),
  useCaptureCommands: () => {
    const m = { mutate: vi.fn(), isPending: false };
    return { organize: m, patch: m, remove: m, stop: m, retranscribe: m, transcribeNow: m };
  },
}));
vi.mock('../../contexts/confirm-context-value', () => ({ useConfirm: () => async () => false }));

import CaptureCard from './CaptureCard';
import type { CaptureGroup } from '../../lib/capture-view';
import type { CaptureSummary } from '../../lib/types/capture';

afterEach(() => cleanup());

function group(live: boolean): CaptureGroup {
  const row = {
    id: 'c1', deviceId: 'd1', deviceName: 'Desk PC', groupId: null, title: null,
    live, lanes: ['mic'], interrupted: false, durationMs: 60_000, lagMs: 0,
    startedAtMs: Date.now() - 60_000, hasNotes: false,
  } as unknown as CaptureSummary;
  return {
    key: 'c1', groupId: null, captures: [row], deviceNames: ['Desk PC'], lanes: ['mic'],
    live, durationMs: 60_000, lagMs: 0, startedAtMs: row.startedAtMs, hasNotes: false, interrupted: false,
  } as CaptureGroup;
}

describe('CaptureCard live indicator', () => {
  it('names the state in words and does not pulse', () => {
    const { container } = render(<CaptureCard group={group(true)} devices={[]} retentionDays={7} now={Date.now()} />);
    expect(screen.getByText('Recording')).toBeTruthy();
    expect(container.querySelector('.animate-pulse')).toBeNull();
  });

  it('shows nothing live on an ended capture', () => {
    render(<CaptureCard group={group(false)} devices={[]} retentionDays={7} now={Date.now()} />);
    expect(screen.queryByText('Recording')).toBeNull();
    expect(screen.getByText(/not organized/)).toBeTruthy();
  });
});

describe('CaptureCard title (LIBB-10)', () => {
  it('names an untitled capture by its start time and keeps the device in the meta line', () => {
    const g = group(false);
    const start = new Date(2026, 9, 25, 10, 2).getTime();
    g.captures[0] = { ...g.captures[0], startedAtMs: start };
    g.startedAtMs = start;
    render(<CaptureCard group={g} devices={[]} retentionDays={7} now={start + 120_000} />);
    expect(screen.getByText('Capture - Oct 25, 10:02')).toBeTruthy();
    expect(screen.getByText(/Desk PC/)).toBeTruthy();
  });
});
