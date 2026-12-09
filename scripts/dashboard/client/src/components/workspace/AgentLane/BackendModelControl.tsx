import { useRef, useEffect } from 'react';
import { ChevronDown } from 'lucide-react';
import type { ModelInfo } from '../../../lib/types';
import ModelPicker from '../../ModelPicker';
import ClaudeCodeModelInput from '../../ClaudeCodeModelInput';

/**
 * The Pi <-> Claude Code harness toggle plus the model popover that swaps
 * ModelPicker (Pi catalog) for ClaudeCodeModelInput (Claude aliases).
 *
 * Extracted out of AgentLaneHeader when the councils harness/model cascade
 * became a second consumer, so the pair exists once. The popover's open state is
 * CONTROLLED by the caller: AgentLaneHeader has two sibling popovers whose
 * mutual-exclusion rules it must keep owning.
 */

export type BackendChoice = 'pi' | 'claude-code';

/**
 * Marks a portaled layer as belonging to whatever popover opened it.
 *
 * A dropdown rendered with `createPortal` is a React DESCENDANT but a DOM
 * SIBLING, so a plain `contains()` test calls it "outside". Any such layer
 * inside a Popover must carry this attribute or pressing it will dismiss the
 * popover out from under itself.
 */
export const POPOVER_PORTAL_ATTR = 'data-popover-portal';

/** Small click-outside-dismissable popover wrapper. */
export function Popover({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!ref.current || !target) return;
      if (ref.current.contains(target)) return;
      // A PORTALED CHILD IS NOT OUTSIDE, and reading it as outside made the
      // council's model unchangeable with a mouse. ModelPicker renders its list
      // into document.body, so pressing an option fired this handler, closed the
      // popover and unmounted the option before its `click` could run --
      // `onModelChange` never fired and no request was ever made. Proven in real
      // Chrome: a real mouse click saved nothing, a programmatic `.click()`
      // (which fires no mousedown) saved correctly.
      if (target instanceof Element && target.closest(`[${POPOVER_PORTAL_ATTR}]`)) return;
      onClose();
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div
      ref={ref}
      className="absolute right-0 top-full mt-1 z-30 min-w-[230px] rounded-lg border border-line shadow-xl overflow-hidden [background:linear-gradient(var(--bg-secondary),var(--bg-secondary)),var(--bg-primary)]"
    >
      {children}
    </div>
  );
}

export interface BackendModelControlProps {
  backend: BackendChoice;
  onBackendChange: (b: BackendChoice) => void;
  model: string | null;
  onModelChange: (spec: string | null) => void;
  models: ModelInfo[];
  /** Controlled model-popover state. */
  modelOpen: boolean;
  onModelOpenChange: (open: boolean) => void;
  /** Lights the dot on the active backend button (a live session). */
  connected?: boolean;
  /** Hide the connection dot entirely where there is no live session. */
  showDot?: boolean;
  /**
   * Read-only: a council mid-run, where the server refuses the PUT with 409.
   * The REASON is the caller's to render visibly -- a tooltip nobody hovers is
   * not an explanation.
   */
  disabled?: boolean;
  /** Overrides the model trigger text (e.g. the RESOLVED model plus its tier). */
  modelButtonLabel?: string;
  /** Placeholder for the Pi picker's inherit/default row. */
  modelPlaceholder?: string;
  /** Trigger width cap; the council label is longer than the AgentLane one. */
  modelButtonWidthClass?: string;
  /** Rendered under the picker inside the popover. */
  modelNote?: React.ReactNode;
}

// 44px tall on a finger (design Rule H2), mouse density unchanged. The square
// before: layer is the WebKit rounded hit-test fix (ui/AGENTS.md): a bordered
// rounded control loses its corner pixels without it.
const CONTROL = "relative before:absolute before:content-[''] before:-inset-px inline-flex items-center coarse:justify-center gap-1.5 px-2.5 py-1 coarse:min-h-11 coarse:min-w-11 rounded-md text-cap border transition-press duration-100 active:scale-[0.97]";

const BACKEND_TITLE: Record<BackendChoice, string> = {
  pi: 'Pi backend (in-process)',
  'claude-code': 'Claude Code backend (local subscription session)',
};

export default function BackendModelControl({
  backend,
  onBackendChange,
  model,
  onModelChange,
  models,
  modelOpen,
  onModelOpenChange,
  connected = false,
  showDot = true,
  disabled = false,
  modelButtonLabel,
  modelPlaceholder = 'Default',
  modelButtonWidthClass = 'max-w-[180px]',
  modelNote,
}: BackendModelControlProps) {
  return (
    <>
      {(['pi', 'claude-code'] as BackendChoice[]).map((b) => {
        const active = backend === b;
        return (
          <button
            key={b}
            type="button"
            disabled={disabled}
            aria-pressed={active}
            onClick={() => { if (!active) onBackendChange(b); }}
            className={`${CONTROL} font-medium ${
              active
                ? 'border-line-strong text-fg bg-surface-2'
                : 'border-line text-fg-2 hover:border-line-strong hover:text-fg'
            } ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
            title={BACKEND_TITLE[b]}
          >
            {showDot && (
              <span className={`w-1.5 h-1.5 rounded-full ${active && connected ? 'bg-accent' : 'bg-fg-muted'}`} />
            )}
            {b === 'pi' ? 'Pi' : 'Claude Code'}
          </button>
        );
      })}

      <div className="relative">
        <button
          type="button"
          disabled={disabled}
          onClick={() => onModelOpenChange(!modelOpen)}
          className={`${CONTROL} text-fg-2 border-line hover:border-line-strong hover:text-fg ${modelButtonWidthClass} ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
          title="Model"
        >
          <span className="truncate">{modelButtonLabel ?? `Model: ${model || 'Default'}`}</span>
          <ChevronDown className="w-3 h-3 shrink-0" />
        </button>
        <Popover open={modelOpen} onClose={() => onModelOpenChange(false)}>
          <div className="p-3 min-w-[260px]">
            {backend === 'claude-code' ? (
              <ClaudeCodeModelInput value={model} onChange={onModelChange} compact />
            ) : (
              <ModelPicker value={model} onChange={onModelChange} models={models} placeholder={modelPlaceholder} fullWidth />
            )}
            {modelNote}
          </div>
        </Popover>
      </div>
    </>
  );
}
