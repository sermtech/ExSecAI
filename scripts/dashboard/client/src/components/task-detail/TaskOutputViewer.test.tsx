// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import TaskOutputViewer from './TaskOutputViewer';
import { sessionTime } from './task-output';
import type { Event } from '../../lib/types';

vi.mock('../logs/ActivityCardStream', () => ({ ActivityCardStream: () => <div>LOG STREAM</div> }));
vi.mock('../files/FilePreviewModal', () => ({ FilePreviewModal: () => null }));
vi.mock('./SubagentPanel', () => ({ default: () => null }));
vi.mock('../RevealButton', () => ({ default: () => null }));

afterEach(cleanup);

function ui(status: string, statsEvents: Event[] = []) {
  return (
    <TaskOutputViewer
      taskName="a.md"
      taskStatus={status}
      isMobile={false}
      outputs={[]}
      resultData={null}
      traceEvents={[]}
      statsEvents={statsEvents}
      logLines={[]}
      streamLines={[]}
      collapsedFolders={new Set()}
      previewFile={null}
      onToggleFolder={() => {}}
      onPreviewFile={() => {}}
      onRefreshOutputs={() => {}}
    />
  );
}
const selected = () => screen.getByRole('tab', { selected: true }).textContent;

describe('TaskOutputViewer: which tab', () => {
  it('a Failed task opens on Results, where the reason is (TASKS-12)', () => {
    render(ui('Failed'));
    expect(selected()).toBe('Results');
  });

  it('a run that starts while open moves to Log (TASKS-38)', () => {
    const { rerender } = render(ui('Pending'));
    expect(selected()).toBe('Files');
    rerender(ui('In Progress'));
    expect(selected()?.startsWith('Log')).toBe(true);
    expect(screen.getByText('LOG STREAM')).toBeTruthy();
  });

  it('wires each tab to its panel and moves with the arrow keys (TASKS-33)', () => {
    render(ui('Pending'));
    const files = screen.getByRole('tab', { name: 'Files' });
    const panel = screen.getByRole('tabpanel');
    expect(files.getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.getAttribute('aria-labelledby')).toBe(files.id);
    expect(screen.getAllByRole('tab').filter(t => t.tabIndex === 0)).toHaveLength(1);
    fireEvent.keyDown(files, { key: 'ArrowRight' });
    expect(selected()).toBe('Results');
  });
});

describe('Session tab time (TASKS-30)', () => {
  it('reads the stats row\'s `completed`, which is what the ledger writes', () => {
    const iso = '2026-10-27T12:00:00.000Z';
    render(ui('Completed', [{ type: 'stats', completed: iso, cost: 0.5 } as unknown as Event]));
    fireEvent.click(screen.getByRole('tab', { name: 'Session' }));
    expect(screen.queryByText('Invalid Date')).toBeNull();
    expect(screen.getByText(new Date(iso).toLocaleString())).toBeTruthy();
  });

  it('says so when no time is recorded', () => {
    expect(sessionTime({ ts: '', completed: undefined })).toBe('Time not recorded');
  });
});
