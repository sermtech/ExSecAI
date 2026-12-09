import { ShieldAlert } from 'lucide-react';
import type { CouncilTools, CouncilBackend } from '../../lib/types';
import { TOOL_META, seatInitial } from './council-meta';

// A seat's initial on a neutral surface (calm redesign: no per-seat hue). `color`
// is the seat's theme ink from council-meta#buildSeatColors; the speaking ring
// uses it, so the live speaker is marked by a ring, not by a fill.
export function Avatar({ label, color, size = 30, speaking = false }: { label: string; color: string; size?: number; speaking?: boolean }) {
  return (
    <span
      className="rounded-full flex-shrink-0 flex items-center justify-center font-semibold bg-surface-2 border border-line text-fg-2"
      style={{
        width: size, height: size, fontSize: Math.round(size * 0.4),
        boxShadow: speaking ? `0 0 0 2px var(--bg-primary), 0 0 0 3px ${color}` : undefined,
      }}
    >
      {seatInitial(label)}
    </span>
  );
}

export function ToolPill({ tools }: { tools: CouncilTools }) {
  const m = TOOL_META[tools];
  return (
    <span className={`inline-flex items-center gap-1 text-micro font-medium ${m.cls}`}>
      {tools === 'full' && <ShieldAlert className="w-3 h-3" aria-hidden="true" />}
      {m.label}
    </span>
  );
}

// Backend + model name; className lets each call-site keep its own pill sizing.
// A null backend means the seat INHERITS the council harness -- call sites that
// know the council should pass the already-resolved value instead.
export function BackendPill({ backend, model, className = '' }: { backend: CouncilBackend | null; model: string | null; className?: string }) {
  const name = backend === null ? 'Inherit' : backend === 'pi' ? 'Pi' : 'Claude';
  return (
    <span className={`font-mono rounded-full bg-[var(--bg-input)] border border-line text-fg-2 ${className}`}>
      {name}{model ? ` - ${model.split('/').pop()}` : ''}
    </span>
  );
}
