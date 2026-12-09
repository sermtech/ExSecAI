import { useState } from 'react';
import { Monitor, Check, AlertTriangle, Loader2 } from 'lucide-react';
import { dehydratePage } from '../../lib/dehydrate';
import { buildPageContextBlock, PAGE_CONTEXT_MAX_ELEMENTS } from '../../lib/pageContext';

/**
 * "Attach current view" -- Phase 4 of docs/plans/2026-07-31-page-agent-adoption.md.
 *
 * The ONLY caller of `buildPageContextBlock` in the app, and a unit test asserts that
 * by walking the source tree (pageContext.test.ts). That is not ceremony: the plan's
 * whole injection argument rests on "user-initiated only, one click, one turn", which
 * is a property of the call graph and would be quietly lost by a future effect that
 * decided to attach the view automatically.
 *
 * It stages the block in the composer and stops. It never sends: the user reads what
 * is about to go to a tool-bearing agent, edits or deletes it, and presses send.
 */

/**
 * Mark a subtree to be left out of the attached view. The chat panel wears this,
 * because the user means "the screen behind this panel" and the composer's own
 * controls -- including this chip -- are noise the agent would then reason about.
 *
 * It is applied TRANSIENTLY, only for the duration of one capture, and deliberately
 * not as a permanent `data-page-agent-ignore`: the panel is always mounted (closed or
 * open), so hiding it permanently would delete real controls from the Phase 1 golden
 * snapshots, which exist precisely to fail when a control disappears.
 */
export const PAGE_CONTEXT_EXCLUDE_ATTR = 'data-page-context-exclude';

async function captureView() {
  const excluded = Array.from(document.querySelectorAll(`[${PAGE_CONTEXT_EXCLUDE_ATTR}]`));
  for (const el of excluded) el.setAttribute('data-page-agent-ignore', 'true');
  try {
    // includeState: a blind five-arm experiment scored the stateless block at 4 of 12
    // pre-registered questions with 2 confidently WRONG, and this one at 11 of 12 with
    // none wrong, for six percent more text (test/manual/_perf/pagectx/).
    // accessibleNames: without it, seven identical <select> elements under "Default
    // Profile per Session Type" arrive anonymous and the only way to say which one is
    // council's is to count. Same information a screen reader needs.
    return await dehydratePage({
      maxElements: PAGE_CONTEXT_MAX_ELEMENTS,
      includeState: true,
      accessibleNames: true,
      // includeDisabled: the vendored walker treats a disabled control as
      // non-interactive (dom_tree.js:840), so a greyed-out button never reached the
      // block at all -- and "why can I not click this" is what the block is for.
      includeDisabled: true,
    });
  } finally {
    // Restored even if the walk throws, or the app is left permanently invisible to
    // every later capture and to the harnesses that share this one dehydrator.
    for (const el of excluded) el.removeAttribute('data-page-agent-ignore');
  }
}

export type AttachViewPhase = 'idle' | 'busy' | 'staged';

/**
 * The one capture-and-stage action, shared by this chip and the composer's "+"
 * menu row (D11: Attach current view lives in "+"). It stays in THIS file so the
 * block keeps exactly one builder in the source tree (pageContext.test.ts).
 */
// eslint-disable-next-line react-refresh/only-export-components -- the block builder must stay in this one file (pageContext.test.ts)
export function useAttachView(onStage: (block: string) => void): {
  phase: AttachViewPhase;
  error: string | null;
  attach: () => Promise<void>;
} {
  const [phase, setPhase] = useState<AttachViewPhase>('idle');
  const [error, setError] = useState<string | null>(null);

  const attach = async () => {
    setPhase('busy');
    setError(null);
    try {
      const page = await captureView();
      onStage(buildPageContextBlock({
        ...page,
        width: window.innerWidth,
        capturedAt: new Date().toISOString(),
      }));
      setPhase('staged');
      setTimeout(() => setPhase('idle'), 2000);
    } catch (err) {
      // Fail visible. A capture that produced nothing must not stage an empty block
      // that reads to the agent as "this screen offers nothing".
      setError(err instanceof Error ? err.message : String(err));
      setPhase('idle');
    }
  };

  return { phase, error, attach };
}

export default function AttachViewChip({ onStage }: { onStage: (block: string) => void }) {
  const { phase, error, attach: handleClick } = useAttachView(onStage);

  return (
    <div className="mb-1.5 flex items-center gap-2">
      <button
        type="button"
        onClick={handleClick}
        disabled={phase === 'busy'}
 title="Attach a text description of the controls on this screen to your message. You can read and edit it before sending."
 className={`flex items-center gap-1.5 px-2 py-1 coarse:min-h-11 rounded-md text-cap font-medium transition-press duration-100 active:scale-[0.97] disabled:opacity-60 ${
 phase === 'staged'
            ? 'bg-ok/15 text-ok'
            : 'text-fg-muted hover:text-fg-2 hover:bg-surface-2'
        }`}
      >
        {phase === 'busy' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
        {phase === 'staged' && <Check className="w-3.5 h-3.5" />}
        {phase === 'idle' && <Monitor className="w-3.5 h-3.5" />}
        {phase === 'staged' ? 'View attached' : 'Attach current view'}
      </button>
      {error && (
        <span className="flex items-center gap-1 text-cap text-err" role="alert">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          {error}
        </span>
      )}
    </div>
  );
}
