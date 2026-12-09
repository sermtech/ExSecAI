/**
 * The ONE entry point for drawing `show_ui` blocks, on every chat surface and in Live
 * Assist. Lazy, so react-lang and recharts load only when a block exists.
 */
import { lazy, Suspense } from 'react';
import type { UiBlock } from '../../lib/agent-activity-types';

const UiBlockView = lazy(() => import('./UiBlockView'));

export default function UiBlocks({ blocks }: { blocks: UiBlock[] | undefined }) {
  if (!blocks || blocks.length === 0) return null;
  return (
    <Suspense fallback={<div className="mt-2 text-cap text-[var(--text-muted)]">Loading block...</div>}>
      <UiBlockView blocks={blocks} />
    </Suspense>
  );
}
