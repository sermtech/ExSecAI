/**
 * Renders `show_ui` blocks (docs/plans/2026-10-08-generative-ui.md 4.4). The server
 * already refused any program that would not render as written, so a failure here is a
 * renderer bug or a version skew -- it is SHOWN (message and source), never swallowed, and
 * it stays inside its own block so the rest of the message still renders.
 *
 * Default export, loaded only through `UiBlocks.tsx`'s lazy import.
 */
// FIRST: every module that loads react-lang at runtime sets the devtools flag before it.
import './suppressDevtools';
import { Component, type ReactNode } from 'react';
import { Renderer } from '@openuidev/react-lang';
import type { UiBlock } from '../../lib/agent-activity-types';
import { uiLibrary } from './uiLibrary';

export class BlockBoundary extends Component<{ block: UiBlock; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div data-testid="ui-block-error" className="text-cap">
        <div className="text-[var(--status-error)]">Could not draw this block: {error.message}</div>
        <pre className="mt-1 whitespace-pre-wrap break-words text-[var(--text-muted)]">{this.props.block.source}</pre>
      </div>
    );
  }
}

export default function UiBlockView({ blocks }: { blocks: UiBlock[] }) {
  return (
    <>
      {blocks.map((block) => (
        <div key={block.id} data-testid="ui-block" className="mt-2 min-w-0" aria-label={block.title}>
          <BlockBoundary block={block}>
            <Renderer response={block.source} library={uiLibrary} isStreaming={false} />
          </BlockBoundary>
        </div>
      ))}
    </>
  );
}
