// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import AgentActivity from './AgentActivity';
import type { ActivityCapabilities, ActivityRecord } from '../../lib/agent-activity-types';

// jsdom implements no scrollIntoView; opening a card scrolls it into view.
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = function () {};

afterEach(() => cleanup());

const FULL_REPORTED: ActivityCapabilities = { thinking: 'text', toolInput: true, toolOutput: true, toolProgress: true };

function baseRecord(overrides: Partial<ActivityRecord> = {}): ActivityRecord {
  return {
    v: 1,
    harness: 'pi',
    reported: FULL_REPORTED,
    items: [],
    ...overrides,
  };
}

function openActivity() {
  fireEvent.click(screen.getByRole('button', { name: /thought|thinking/i }));
}

describe('AgentActivity: rendering gate', () => {
  it('renders nothing for a null record when not live', () => {
    const { container } = render(<AgentActivity record={null} live={false} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders nothing for a record with no items when not live', () => {
    const { container } = render(<AgentActivity record={baseRecord()} live={false} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders while live even with no items yet', () => {
    render(<AgentActivity record={baseRecord()} live={true} />);
    expect(screen.getByRole('button', { name: /thinking/i })).toBeTruthy();
  });
});

describe('AgentActivity: collapsed summary', () => {
  it('is collapsed by default and hides item content', () => {
    const record = baseRecord({
      items: [
        { kind: 'tool', stepId: '1', tool: 'bash', input: { command: 'ls' }, status: 'done', startedAt: 0, endedAt: 500, output: 'a.txt' },
      ],
    });
    render(<AgentActivity record={record} live={false} />);
    const toggle = screen.getByRole('button', { name: /thought/i });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('a.txt')).toBeNull();
  });

  it('shows a live summary with tool count and elapsed time', () => {
    const record = baseRecord({
      items: [
        { kind: 'tool', stepId: '1', tool: 'bash', input: { command: 'ls' }, status: 'running', startedAt: Date.now() - 12000 },
      ],
    });
    render(<AgentActivity record={record} live={true} />);
    expect(screen.getByText('Thinking · 1 tool · 0:12')).toBeTruthy();
  });

  it('shows a done summary without elapsed time when the run took under a second', () => {
    const record = baseRecord({
      items: [
        { kind: 'tool', stepId: '1', tool: 'bash', input: {}, status: 'done', startedAt: 0, endedAt: 100 },
        { kind: 'tool', stepId: '2', tool: 'read', input: {}, status: 'done', startedAt: 0, endedAt: 100 },
      ],
    });
    render(<AgentActivity record={record} live={false} />);
    expect(screen.getByText('Thought · 2 tools')).toBeTruthy();
  });

  // Calm redesign: a finished run names how long its tools took, first start to
  // last end ("Thought . 2 tools . 0:12" in the approved prototype).
  it('shows a done summary with the run time once it reaches a second', () => {
    const record = baseRecord({
      items: [
        { kind: 'tool', stepId: '1', tool: 'web_search', input: {}, status: 'done', startedAt: 1000, endedAt: 5000 },
        { kind: 'tool', stepId: '2', tool: 'task.create', input: {}, status: 'done', startedAt: 9000, endedAt: 13000 },
      ],
    });
    render(<AgentActivity record={record} live={false} />);
    expect(screen.getByText('Thought · 2 tools · 0:12')).toBeTruthy();
  });

  it('draws no coloured left border on the card', () => {
    const record = baseRecord({
      items: [{ kind: 'tool', stepId: '1', tool: 'bash', input: {}, status: 'done', startedAt: 0, endedAt: 100 }],
    });
    render(<AgentActivity record={record} live={false} />);
    expect(screen.getByTestId('agent-activity').className).not.toMatch(/border-l-/);
  });
});

describe('AgentActivity: thinking', () => {
  it('expands to show thinking text', () => {
    const record = baseRecord({
      items: [{ kind: 'thinking', text: 'Let me consider the options.' }],
    });
    render(<AgentActivity record={record} live={false} />);
    openActivity();
    expect(screen.getByText('Let me consider the options.')).toBeTruthy();
  });

  it('shows redacted wording with tokens', () => {
    const record = baseRecord({
      harness: 'claude-code',
      items: [{ kind: 'thinking', text: '', redacted: true, tokens: 42 }],
    });
    render(<AgentActivity record={record} live={false} />);
    openActivity();
    expect(screen.getByText('Thinking (~42 tokens) -- text not exposed by claude-code')).toBeTruthy();
  });

  it('shows redacted wording without tokens', () => {
    const record = baseRecord({
      harness: 'claude-code',
      items: [{ kind: 'thinking', text: '', redacted: true }],
    });
    render(<AgentActivity record={record} live={false} />);
    openActivity();
    expect(screen.getByText('Thinking -- text not exposed by claude-code')).toBeTruthy();
  });

  it('says thinking is not reported by the harness', () => {
    const record = baseRecord({
      harness: 'generic-harness',
      reported: { thinking: 'none', toolInput: true, toolOutput: true, toolProgress: false },
      items: [{ kind: 'tool', stepId: '1', tool: 'bash', input: {}, status: 'done', startedAt: 0, endedAt: 100 }],
    });
    render(<AgentActivity record={record} live={false} />);
    openActivity();
    expect(screen.getByText('Thinking is not reported by generic-harness')).toBeTruthy();
  });
});

describe('AgentActivity: tool rows', () => {
  it('expands a tool row to show its full input', () => {
    const record = baseRecord({
      items: [{ kind: 'tool', stepId: '1', tool: 'bash', input: { command: 'ls -la /tmp' }, status: 'done', startedAt: 0, endedAt: 100 }],
    });
    render(<AgentActivity record={record} live={false} />);
    openActivity();
    fireEvent.click(screen.getByRole('button', { name: /bash/i }));
    // the collapsed row's one-line summary shows the same text as the full input block,
    // so there are two matches -- assert the full-input <pre> is one of them.
    const matches = screen.getAllByText('ls -la /tmp');
    expect(matches.some((el) => el.tagName === 'PRE')).toBe(true);
  });

  it('cuts output at 2048 chars and reveals the rest with show all', () => {
    const long = 'x'.repeat(3000);
    const record = baseRecord({
      items: [{ kind: 'tool', stepId: '1', tool: 'bash', input: { command: 'echo' }, status: 'done', startedAt: 0, endedAt: 100, output: long }],
    });
    render(<AgentActivity record={record} live={false} />);
    openActivity();
    fireEvent.click(screen.getByRole('button', { name: /bash/i }));

    const before = screen.getByTestId('tool-output-1').textContent ?? '';
    expect(before.length).toBe(2048);

    fireEvent.click(screen.getByRole('button', { name: /show all/i }));
    const after = screen.getByTestId('tool-output-1').textContent ?? '';
    expect(after.length).toBe(3000);
  });

  it('shows the output-not-saved wording', () => {
    const record = baseRecord({
      items: [{ kind: 'tool', stepId: '1', tool: 'bash', input: { command: 'cat .env' }, status: 'done', startedAt: 0, endedAt: 100, outputOmitted: true }],
    });
    render(<AgentActivity record={record} live={false} />);
    openActivity();
    fireEvent.click(screen.getByRole('button', { name: /bash/i }));
    expect(screen.getByText('output not saved -- Settings > Chat activity')).toBeTruthy();
  });

  it('shows a harness-does-not-report-output line when there is no output at all', () => {
    const record = baseRecord({
      harness: 'some-harness',
      reported: { thinking: 'text', toolInput: true, toolOutput: false, toolProgress: false },
      items: [{ kind: 'tool', stepId: '1', tool: 'bash', input: { command: 'ls' }, status: 'done', startedAt: 0, endedAt: 100 }],
    });
    render(<AgentActivity record={record} live={false} />);
    openActivity();
    fireEvent.click(screen.getByRole('button', { name: /bash/i }));
    expect(screen.getByText('some-harness does not report tool output')).toBeTruthy();
  });

  it('shows truncated wording for input and output', () => {
    const record = baseRecord({
      items: [
        {
          kind: 'tool',
          stepId: '1',
          tool: 'write',
          input: { path: 'a.txt' },
          status: 'done',
          startedAt: 0,
          endedAt: 100,
          output: 'partial',
          truncated: { input: 120, output: 45 },
        },
      ],
    });
    render(<AgentActivity record={record} live={false} />);
    openActivity();
    fireEvent.click(screen.getByRole('button', { name: /write/i }));
    expect(screen.getByText('120 characters not shown (size limit)')).toBeTruthy();
    expect(screen.getByText('45 characters not shown (size limit)')).toBeTruthy();
  });

  it('shows an error tool status', () => {
    const record = baseRecord({
      items: [{ kind: 'tool', stepId: '1', tool: 'bash', input: { command: 'false' }, status: 'error', startedAt: 0, endedAt: 50, output: 'boom' }],
    });
    render(<AgentActivity record={record} live={false} />);
    openActivity();
    const rowToggle = screen.getByRole('button', { name: /bash/i });
    expect(rowToggle.querySelector('[data-status="error"]')).toBeTruthy();
  });
});

// CHAT-23 (calm fixes, 2026-10-27): expanding the LAST activity card opened its
// rows under the composer, out of sight. Opening one brings it into view.
describe('AgentActivity: opening scrolls it into view', () => {
  const record = () => baseRecord({
    items: [{ kind: 'tool', stepId: '1', tool: 'bash', input: { command: 'ls' }, status: 'done', startedAt: 0, endedAt: 500, output: 'a.txt' }],
  });

  it('a click that opens the card scrolls the card into view, nearest edge', () => {
    const calls: Array<{ el: Element; arg: unknown }> = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, arg?: unknown) { calls.push({ el: this, arg }); };
    try {
      render(<AgentActivity record={record()} live={false} />);
      expect(calls).toHaveLength(0);
      openActivity();
      expect(calls).toHaveLength(1);
      expect(calls[0].el).toBe(screen.getByTestId('agent-activity'));
      expect(calls[0].arg).toEqual({ block: 'nearest' });
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('a card that STARTS open does not scroll the transcript on mount', () => {
    const calls: unknown[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function () { calls.push(1); };
    try {
      render(<AgentActivity record={record()} live={false} defaultOpen />);
      expect(calls).toHaveLength(0);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});
