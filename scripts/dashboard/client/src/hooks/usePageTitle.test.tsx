// @vitest-environment jsdom
/**
 * Page titles nest: a task page titles itself, and a maximized chat over it
 * titles itself too. The innermost (last mounted) wins; when it goes, the outer
 * title comes back rather than the route's generic name.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, renderHook, cleanup } from '@testing-library/react';
import { usePageTitle, usePageTitleOverride } from './usePageTitle';

afterEach(() => cleanup());

function Titled({ title }: { title: string | null }) {
  usePageTitle(title);
  return null;
}

function Probe({ onTitle }: { onTitle: (t: string | null) => void }) {
  onTitle(usePageTitleOverride());
  return null;
}

function setup(outer: string | null, inner: string | null | undefined) {
  let seen: string | null = null;
  const tree = (o: string | null, i: string | null | undefined) => (
    <>
      <Probe onTitle={(t) => { seen = t; }} />
      <Titled title={o} />
      {i !== undefined && <Titled title={i} />}
    </>
  );
  const view = render(tree(outer, undefined));
  if (inner !== undefined) view.rerender(tree(outer, inner));
  return { view, tree, title: () => seen };
}

describe('usePageTitle', () => {
  it('a page publishes its title and clears it on unmount', () => {
    const { result: probe } = renderHook(() => usePageTitleOverride());
    const page = renderHook(() => usePageTitle('Quarterly report'));
    expect(probe.current).toBe('Quarterly report');
    page.unmount();
    expect(probe.current).toBeNull();
  });

  it('the last mounted title wins, and unmounting it restores the outer one', () => {
    const { view, tree, title } = setup('Task A', 'Chat X');
    expect(title()).toBe('Chat X');
    view.rerender(tree('Task A', undefined));
    expect(title()).toBe('Task A');
  });

  it('an outer title change does not jump above the inner one', () => {
    const { view, tree, title } = setup('Task A', 'Chat X');
    view.rerender(tree('Task B', 'Chat X'));
    expect(title()).toBe('Chat X');
    view.rerender(tree('Task B', undefined));
    expect(title()).toBe('Task B');
  });

  it('an empty inner title does not hide the outer one', () => {
    const { title } = setup('Task A', '');
    expect(title()).toBe('Task A');
  });
});
