// @vitest-environment jsdom
/**
 * The thread review (calm redesign 2026-10-27, C-224..C-226).
 *
 * C-225 was a GAP: the only way to comment on a diff line was a "+" drawn on
 * HOVER, which a finger never produces. Tapping (clicking) the line itself now
 * opens the comment box under it; the hover "+" stays for a mouse.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import type { ReactNode } from 'react';
import ThreadDiffView from './ThreadDiffView';
import { ToastContext } from '../../contexts/toast-context-value';
import type { Thread, ThreadDiff } from '../../lib/types/thread';

afterEach(cleanup);

/** A phone: the line tap is honoured only on a coarse pointer. */
function setPointer(coarse: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: coarse && query.includes('coarse'), media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
beforeEach(() => setPointer(false));

const mut = () => ({ mutate: vi.fn(), isPending: false });
function makeCommands() {
  return { comment: mut(), markDone: mut(), merge: mut(), requestChanges: mut(), stop: mut() };
}

function makeThread(over: Partial<Thread> = {}): Thread {
  return {
    id: 'th-1', title: 'Tidy gitignore', prompt: 'p', mode: 'local', status: 'needs_review',
    planFirst: false, source: 'user', model: null, agent: 'pi', worktree: null, branch: null,
    baseBranch: null, plan: null, parentId: null, planStyle: 'text', planTasks: null,
    attemptGroup: null, createdAt: '2026-06-19T14:57:00Z', startedAt: null, endedAt: null,
    readAt: null, result: null, mergedDiff: null, cost: null, ...over,
  } as Thread;
}

const diff: ThreadDiff = {
  base: 'main',
  files: [
    { path: '.gitignore', added: 2, removed: 0, binary: false,
      patch: '@@ -2,3 +2,5 @@ node_modules\n dist\n+OWNER/doctoral-master/\n+doctoral-master/OWNER/' },
    { path: 'docs/CLAUDE.md', added: 1, removed: 3, binary: false, patch: '@@ -1,3 +1 @@\n-a\n-b\n-c\n+d' },
  ],
};

function Toasts({ children }: { children: ReactNode }) {
  return (
    <ToastContext.Provider value={{ toasts: [], showToast: vi.fn(), hideToast: vi.fn() }}>
      {children}
    </ToastContext.Provider>
  );
}

function mount(thread = makeThread(), commands = makeCommands()) {
  render(
    <Toasts>
      <ThreadDiffView wsId="ws-1" thread={thread} commands={commands as never} diff={diff}
        isError={false} error={null} onCommentSent={vi.fn()} />
    </Toasts>,
  );
  return commands;
}

describe('ThreadDiffView', () => {
  it('opens the comment box when a diff LINE is tapped -- no hover needed (C-225)', () => {
    setPointer(true);
    const commands = mount();
    expect(screen.getByText('Tap a line to comment')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Comment on this line' })).toBeNull();
    fireEvent.click(screen.getByText('OWNER/doctoral-master/'));
    const box = screen.getByRole('textbox', { name: 'Comment on this line' });
    fireEvent.change(box, { target: { value: 'keep the junction' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to agent' }));
    expect(commands.comment.mutate).toHaveBeenCalledOnce();
    // The displayed FILE line (3), not the index in the patch text (2) --
    // CODE-02: the agent was pointed at hello.txt:6 for a comment on line 1.
    expect(commands.comment.mutate.mock.calls[0][0]).toMatchObject({
      threadId: 'th-1', path: '.gitignore', line: 3, side: 'new', body: 'keep the junction',
    });
  });

  it('a comment in a LATER hunk carries that line\'s file number; a removed line its old number (CODE-02)', () => {
    setPointer(true);
    const commands = makeCommands();
    const multi: ThreadDiff = {
      base: 'main',
      files: [{
        path: 'src/app.ts', added: 1, removed: 1, binary: false,
        patch: 'diff --git a/src/app.ts b/src/app.ts\nindex 1..2 100644\n--- a/src/app.ts\n+++ b/src/app.ts\n'
          + '@@ -1,2 +1,2 @@\n first\n second\n@@ -40,3 +40,3 @@ fn()\n keep\n-gone line\n+fresh line\n tail\n',
      }],
    };
    render(
      <Toasts>
        <ThreadDiffView wsId="ws-1" thread={makeThread()} commands={commands as never} diff={multi}
          isError={false} error={null} onCommentSent={vi.fn()} />
      </Toasts>,
    );
    fireEvent.click(screen.getByText('fresh line'));
    expect(screen.getByText(/Comment on line 41/)).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment on this line' }), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to agent' }));
    expect(commands.comment.mutate.mock.calls[0][0]).toMatchObject({ path: 'src/app.ts', line: 41, side: 'new' });

    fireEvent.click(screen.getByText('gone line'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment on this line' }), { target: { value: 'y' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to agent' }));
    // A removed line exists only in the OLD file: its number is the old file's
    // (41), and `side: 'old'` tells the server which file that number counts in.
    expect(commands.comment.mutate.mock.calls[1][0]).toMatchObject({ path: 'src/app.ts', line: 41, side: 'old' });
  });

  it('renders file-header lines whole, with no comment control and no phantom last row (CODE-14)', () => {
    setPointer(true);
    const newFile: ThreadDiff = {
      base: 'main',
      files: [{
        path: 'hello.txt', added: 1, removed: 0, binary: false,
        patch: 'diff --git a/hello.txt b/hello.txt\nnew file mode 100644\nindex 0000000..45b983b\n--- /dev/null\n+++ b/hello.txt\n@@ -0,0 +1 @@\n+hi\n',
      }],
    };
    render(
      <Toasts>
        <ThreadDiffView wsId="ws-1" thread={makeThread()} commands={makeCommands() as never} diff={newFile}
          isError={false} error={null} onCommentSent={vi.fn()} />
      </Toasts>,
    );
    expect(screen.getByText('new file mode 100644')).toBeTruthy();
    const rows = document.querySelectorAll('[data-diff-line]');
    expect(rows).toHaveLength(7);
    expect(rows[rows.length - 1].textContent).toContain('hi');
    fireEvent.click(screen.getByText('new file mode 100644'));
    expect(screen.queryByRole('textbox', { name: 'Comment on this line' })).toBeNull();
  });

  it('a mouse click on a line keeps selecting text; the "+" opens the box', () => {
    mount();
    fireEvent.click(screen.getByText('OWNER/doctoral-master/'));
    expect(screen.queryByRole('textbox', { name: 'Comment on this line' })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Add comment on this line' })[1]);
    expect(screen.getByRole('textbox', { name: 'Comment on this line' })).toBeTruthy();
  });

  it('does not open a comment box for a hunk header', () => {
    setPointer(true);
    mount();
    fireEvent.click(screen.getByText(/@@ -2,3 \+2,5 @@/));
    expect(screen.queryByRole('textbox', { name: 'Comment on this line' })).toBeNull();
  });

  it('numbers the lines on the new side', () => {
    mount();
    const row = screen.getByText('OWNER/doctoral-master/').closest('[data-diff-line]') as HTMLElement;
    expect(row.textContent).toContain('3');
  });

  it('lists every changed file with its +/- and switches the patch on select', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: /docs\/CLAUDE\.md/ }));
    expect(screen.getByText('d')).toBeTruthy();
    expect(screen.queryByText('OWNER/doctoral-master/')).toBeNull();
  });

  it('local needs_review: Mark done is the ONE accent-filled control, Request changes is neutral', () => {
    const commands = mount();
    const done = screen.getByRole('button', { name: 'Mark done' });
    const request = screen.getByRole('button', { name: 'Request changes' });
    expect(done.className).toContain('bg-accent');
    expect(request.className).not.toContain('bg-accent');
    const filled = screen.getAllByRole('button').filter((b) => /(^|\s)bg-accent(\s|$)/.test(b.className));
    expect(filled).toHaveLength(1);
    fireEvent.click(done);
    expect(commands.markDone.mutate).toHaveBeenCalledWith('th-1');
  });

  it('worktree needs_review keeps merge, request changes and copy worktree path', () => {
    mount(makeThread({ mode: 'worktree', worktree: 'E:/wt/th-1', baseBranch: 'main' }));
    expect(screen.getByRole('button', { name: /Approve and merge to main/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Request changes' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Copy worktree path/ })).toBeTruthy();
  });

  it('conflict keeps Merge again and Stop thread; Stop is not red-outlined', () => {
    const commands = mount(makeThread({ status: 'conflict', mode: 'worktree' }));
    const stop = screen.getByRole('button', { name: 'Stop thread' });
    expect(stop.className).not.toMatch(/border-err|text-err|status-error/);
    fireEvent.click(stop);
    expect(commands.stop.mutate).toHaveBeenCalledWith('th-1');
    expect(screen.getByRole('button', { name: 'Merge again' })).toBeTruthy();
  });

  it('request changes sends the typed feedback', () => {
    const commands = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Request changes' }));
    const input = screen.getByRole('textbox', { name: 'Feedback for requested changes' });
    fireEvent.change(input, { target: { value: 'smaller' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(commands.requestChanges.mutate.mock.calls[0][0]).toEqual({ threadId: 'th-1', feedback: 'smaller' });
  });

  it('confirms a sent comment with a toast naming the agent (CODE-03)', () => {
    setPointer(true);
    const showToast = vi.fn();
    const commands = makeCommands();
    commands.comment.mutate.mockImplementation((_vars: unknown, opts: { onSuccess: () => void }) => opts.onSuccess());
    render(
      <ToastContext.Provider value={{ toasts: [], showToast, hideToast: vi.fn() }}>
        <ThreadDiffView wsId="ws-1" thread={makeThread()} commands={commands as never} diff={diff}
          isError={false} error={null} onCommentSent={vi.fn()} />
      </ToastContext.Provider>,
    );
    fireEvent.click(screen.getByText('OWNER/doctoral-master/'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment on this line' }), { target: { value: 'ok' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to agent' }));
    expect(showToast).toHaveBeenCalledWith('success', expect.stringMatching(/Comment sent to pi/));
    expect(screen.queryByRole('textbox', { name: 'Comment on this line' })).toBeNull();
  });

  it('hides the review action bar while a comment box is open (CODE-06)', () => {
    setPointer(true);
    mount();
    expect(screen.getByRole('button', { name: 'Mark done' })).toBeTruthy();
    fireEvent.click(screen.getByText('OWNER/doctoral-master/'));
    expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Mark done' })).toBeTruthy();
  });

  it('a running thread shows the live diff with no action bar', () => {
    mount(makeThread({ status: 'running' }));
    expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Request changes' })).toBeNull();
  });
});
