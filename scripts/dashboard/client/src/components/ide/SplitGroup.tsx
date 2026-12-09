import { Fragment, type ReactNode } from 'react';
import { Group, Panel, Separator, useDefaultLayout } from 'react-resizable-panels';
import type { SplitNode, SplitLeaf, SplitBranch } from '../../lib/split-tree';

interface SplitGroupProps<Id> {
  node: SplitNode<Id>;
  /** localStorage prefix; each branch keeps its own sizes under `<prefix>:<nodeId>`. */
  storagePrefix: string;
  renderLeaf: (leaf: SplitLeaf<Id>) => ReactNode;
  /** Separator styling; the default is the IDE's `--ide-*` palette. */
  separatorClassName?: string;
}

const IDE_SEPARATOR = 'bg-[var(--ide-border)] hover:bg-[var(--ide-accent)] transition-colors';

/**
 * Renders a split tree as nested resizable groups.
 *
 * ONE COMPONENT PER NODE is the load-bearing detail: a dynamic tree cannot call
 * a dynamic number of hooks from a single component, so each branch is its own
 * component instance and calls its own `useDefaultLayout`. Sizes are therefore
 * remembered per branch and survive a reload.
 *
 * ACCEPTED COST: splitting or closing a group changes the DOM ancestry of the
 * leaves involved, so React remounts them. For terminals that means the PTY
 * survives server-side and the view reattaches with a scrollback replay -- the
 * same behaviour as switching projects. Avoiding it entirely would need the
 * terminal views hoisted out of the tree and portalled back in.
 */
export default function SplitGroup<Id>({ node, storagePrefix, renderLeaf, separatorClassName = IDE_SEPARATOR }: SplitGroupProps<Id>) {
  if (node.kind === 'leaf') return <>{renderLeaf(node)}</>;
  return <Branch node={node} storagePrefix={storagePrefix} renderLeaf={renderLeaf} separatorClassName={separatorClassName} />;
}

function Branch<Id>({ node, storagePrefix, renderLeaf, separatorClassName }: {
  node: SplitBranch<Id>;
  storagePrefix: string;
  renderLeaf: (leaf: SplitLeaf<Id>) => ReactNode;
  separatorClassName: string;
}) {
  const layout = useDefaultLayout({
    id: `${storagePrefix}:${node.id}`,
    storage: localStorage,
    panelIds: node.children.map(c => c.id),
  });
  const horizontal = node.orientation === 'row';

  return (
    <Group
      orientation={horizontal ? 'horizontal' : 'vertical'}
      defaultLayout={layout.defaultLayout}
      onLayoutChanged={layout.onLayoutChanged}
    >
      {node.children.map((child, i) => (
        // Fragments add no DOM, so Panel and Separator stay direct children of
        // the Group element, which the library requires.
        <Fragment key={child.id}>
          {i > 0 && (
            <Separator
              className={`${horizontal ? 'w-[3px]' : 'h-[3px]'} ${separatorClassName}`}
            />
          )}
          <Panel id={child.id} minSize="10%">
            <SplitGroup node={child} storagePrefix={storagePrefix} renderLeaf={renderLeaf} separatorClassName={separatorClassName} />
          </Panel>
        </Fragment>
      ))}
    </Group>
  );
}
