// @vitest-environment jsdom
/**
 * The Workspaces-page activity badge.
 *
 * The clause worth pinning hardest is that idle renders NOTHING: the server
 * omits quiet workspaces from the snapshot, so `undefined` is the ordinary
 * steady state and must not paint a chip. The second is that the label names
 * BOTH sources when both are working -- a workspace with a live chat turn and
 * two running threads is not "busy", it is two different things the reader
 * reacts to differently.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import WorkspaceActivityBadge from './WorkspaceActivityBadge';

// This project configures no vitest setup file, so nothing unmounts between
// tests by default -- without this, the second getByRole('status') finds the
// previous test's badge still in the document and fails as "multiple elements".
afterEach(cleanup);

describe('WorkspaceActivityBadge', () => {
  it('renders nothing when the workspace is absent from the snapshot (idle)', () => {
    const { container } = render(<WorkspaceActivityBadge activity={undefined} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders nothing for an all-zero record', () => {
    const { container } = render(
      <WorkspaceActivityBadge activity={{ agent: false, threads: 0, merging: false }} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('names a live chat turn', () => {
    render(<WorkspaceActivityBadge activity={{ agent: true, threads: 0, merging: false }} />);
    expect(screen.getByRole('status').textContent).toContain('agent');
  });

  it('counts threads and pluralises', () => {
    const { rerender } = render(
      <WorkspaceActivityBadge activity={{ agent: false, threads: 1, merging: false }} />,
    );
    expect(screen.getByRole('status').textContent).toContain('1 thread');
    rerender(<WorkspaceActivityBadge activity={{ agent: false, threads: 3, merging: false }} />);
    expect(screen.getByRole('status').textContent).toContain('3 threads');
  });

  it('names BOTH sources when both are working, rather than collapsing to "busy"', () => {
    render(<WorkspaceActivityBadge activity={{ agent: true, threads: 2, merging: false }} />);
    expect(screen.getByRole('status').textContent).toContain('agent + 2 threads');
  });

  it('leads with merging -- it is the one mutating the working tree', () => {
    render(<WorkspaceActivityBadge activity={{ agent: true, threads: 0, merging: true }} />);
    expect(screen.getByRole('status').textContent).toMatch(/^merging/);
  });

  it('carries a title so the truncated label is recoverable', () => {
    render(<WorkspaceActivityBadge activity={{ agent: false, threads: 2, merging: false }} />);
    expect(screen.getByRole('status').getAttribute('title')).toBe('Working now: 2 threads');
  });
});
