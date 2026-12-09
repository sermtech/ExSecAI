import { memo, useCallback } from 'react';
import {
  Handle, NodeResizer, Position, type NodeProps,
} from '@xyflow/react';
import { Pencil, Trash2 } from 'lucide-react';

import { getCardMeta } from './cardRegistry';
import { useBoardActions } from './boardActions';
import type { BoardCard } from './types';

/**
 * ONE react-flow node for every card type.
 *
 * FAIL-SOFT PER CARD, at render time: an unknown type or data that fails its own
 * `validate` degrades to a visible red box for that ONE card while the rest of
 * the board still draws. localStorage is hand-editable and a board written by an
 * older build is a real input, so the alternative is a white screen for the
 * whole board because one card has a typo in it.
 *
 * The chrome -- frame, accent rail, header, hover actions, resize handles,
 * connection handles -- lives here, so a card type's Renderer is only its body.
 * That is what keeps "add a card type" down to one registration.
 */

/** All four are sources; the canvas runs in ConnectionMode.Loose so any pair joins. */
const SIDES = [
  { id: 'top', position: Position.Top },
  { id: 'right', position: Position.Right },
  { id: 'bottom', position: Position.Bottom },
  { id: 'left', position: Position.Left },
] as const;

function Broken({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="h-full rounded-[13px] border border-[var(--status-error)]/60 bg-[var(--status-error)]/10 p-3">
      <div className="text-cap font-semibold text-[var(--status-error)]">{title}</div>
      <div className="mt-1 font-mono text-micro leading-snug text-[var(--text-secondary)]">{detail}</div>
    </div>
  );
}

function BoardCardNodeComponent({ data, selected }: NodeProps) {
  const card = (data as { card: BoardCard }).card;
  const { patchCardData, deleteCard, editCard, resizeCard } = useBoardActions();
  const meta = getCardMeta(card.type);

  const onPatch = useCallback(
    (patch: Record<string, unknown>) => patchCardData(card.id, patch),
    [patchCardData, card.id],
  );

  if (!meta) {
    return <Broken title="Unknown card type" detail={`"${card.type}" is not in the registry (card ${card.id})`} />;
  }
  if (!meta.validate(card.data)) {
    return <Broken title={`Malformed ${meta.label.toLowerCase()} card`} detail={`card ${card.id} failed its own validate()`} />;
  }

  const Renderer = meta.Renderer;
  const Icon = meta.icon;

  return (
    <>
      <NodeResizer
        isVisible={selected}
        minWidth={180}
        minHeight={120}
        onResizeEnd={(_e, p) => resizeCard(card.id, { w: Math.round(p.width), h: Math.round(p.height) }, { x: Math.round(p.x), y: Math.round(p.y) })}
        lineClassName="!border-[var(--accent-primary)]/40"
        handleClassName="!h-2 !w-2 !rounded-[2px] !border !border-[var(--accent-primary)] !bg-[var(--bg-primary)]"
      />

      {SIDES.map((side) => (
        <Handle
          key={side.id}
          id={side.id}
          type="source"
          position={side.position}
          className="!h-[9px] !w-[9px] !border-2 !border-[var(--border-focus)] !bg-[var(--bg-primary)] !opacity-35 transition-press group-hover/card:!opacity-100"
        />
      ))}

      <div
        className={`group/card relative flex h-full flex-col overflow-hidden rounded-[13px] border bg-[var(--bg-secondary)] shadow-[0_16px_34px_-24px_rgba(0,0,0,0.85)] backdrop-blur-sm transition-press ${
          selected
            ? 'border-[var(--accent-primary)] ring-2 ring-[var(--accent-subtle)]'
            : 'border-[var(--border-default)] hover:border-[var(--border-hover)]'
        }`}
      >
        {/* The type rail. Same device as FlowNodeCard's status bar, so a board
            card and a flow node read as the same family of object. */}
        <span
          aria-hidden
          className="absolute inset-y-0 left-0 w-[3px]"
          style={{ background: meta.accent, opacity: 0.55 }}
        />

        <header className="flex shrink-0 items-center gap-2 border-b border-[var(--border-default)] bg-[var(--surface-wash)] py-1.5 pl-3.5 pr-1.5">
          <Icon className="h-3 w-3 shrink-0" style={{ color: meta.accent }} />
          <span className="text-micro font-semibold uppercase tracking-[0.16em] text-[var(--text-muted)]">
            {meta.label}
          </span>
          <div className="ml-auto flex items-center gap-0.5 opacity-0 transition-press group-hover/card:opacity-100 focus-within:opacity-100">
            <button
              type="button"
              title="Edit card"
              aria-label={`Edit ${meta.label} card`}
              onClick={() => editCard(card)}
              className="nodrag grid h-6 w-6 place-items-center rounded-md text-[var(--text-muted)] transition-press hover:bg-[var(--nav-hover-bg)] hover:text-[var(--text-primary)]"
            >
              <Pencil className="h-3 w-3" />
            </button>
            <button
              type="button"
              title="Delete card"
              aria-label={`Delete ${meta.label} card`}
              onClick={() => deleteCard(card.id)}
              className="nodrag grid h-6 w-6 place-items-center rounded-md text-[var(--text-muted)] transition-press hover:bg-[var(--status-error)]/15 hover:text-[var(--status-error)]"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-hidden px-3 py-2.5 pl-3.5">
          <Renderer card={card} onPatch={onPatch} />
        </div>
      </div>
    </>
  );
}

export default memo(BoardCardNodeComponent);
