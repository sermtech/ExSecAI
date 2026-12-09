import { memo, useContext } from 'react';
import { Handle, Position, useConnection, type NodeProps } from '@xyflow/react';
import {
  AlertTriangle, Bot, Clock, Code2, GitBranch, GitMerge, Pin, Play, Plus, Repeat, RotateCw, Settings2, StickyNote, Zap,
} from 'lucide-react';

import { NODE_TILE, REFERENCE_SOURCE_HANDLE, REFERENCE_TARGET_HANDLE, type FlowNodeData } from '../../lib/flow-graph';
import { FlowDirectionContext } from '../../lib/flow-autolayout';
import { useNodeHighlight } from '../../lib/reference-highlight';
import { useNodeActions } from '../../lib/node-actions';
import { useNodePinned } from '../../lib/pinned-nodes';
import { useNodeStale } from '../../lib/stale-nodes';
import NodeHoverBar from './NodeHoverBar';
import NoteMarkdown from './NoteMarkdown';
import { StatusWord } from './StatusWord';
import { noteCardClass, noteColorOf, noteWidthOf } from '../../lib/note-style';
import { pluralize } from '../../lib/plural';
import { formatDuration, itemChipLabel, useNodeRun } from '../../lib/run-overlay';
import type { FlowNodeKind, RunNodeStatus } from '../../lib/types';
import { GROUP_ICONS } from './group-icons';

/**
 * ONE card for all nine node kinds.
 *
 * The kind is data rather than a React Flow `type`, because the difference
 * between a step and a merge is an icon and a word -- nine components would be
 * nine places to fix one padding.
 *
 * Visually it is n8n's tile (canvas slice 3, 2026-10-30): a square on the surface
 * colour with the kind's icon in the middle, the label and a muted subtitle UNDER
 * it, and the run's verdict as the tile's border plus a corner icon (never colour
 * alone: the icon is there, and the word is its accessible name and sits in the
 * hover tooltip with the meta chips). Selected is a calm ring. Every colour is a
 * semantic token, so it follows every theme. The box is `NODE_TILE` for every kind
 * but a note, which is what the layouts reserve.
 */

const ICONS: Record<FlowNodeKind, typeof Zap> = {
  trigger: Play,
  step: Zap,
  branch: GitBranch,
  merge: GitMerge,
  subgraph: Repeat,
  loop: Repeat,
  wait: Clock,
  attachment: Settings2,
  note: StickyNote,
};

/** The one-line subtitle under the title. Says what the node IS, in its own terms. */
function subtitleOf(d: FlowNodeData): string {
  const { node, agent, typeInfo } = d;
  if (agent) return `${agent.harness || '(no harness)'}${agent.model ? ` - ${agent.model}` : ''}`;
  if (node.kind === 'attachment') {
    const cfg = node.config ?? {};
    const harness = typeof cfg['harness'] === 'string' ? cfg['harness'] : null;
    const model = typeof cfg['model'] === 'string' ? cfg['model'] : null;
    return [harness, model].filter(Boolean).join(' - ') || 'attachment';
  }
  if (node.kind === 'subgraph') return pluralize(node.graph?.nodes.length ?? 0, 'node');
  return typeInfo?.label ?? node.kind;
}

function Chip({ tone = 'plain', title, children }: {
  tone?: 'plain' | 'warn' | 'err' | 'gate';
  title?: string;
  children: React.ReactNode;
}) {
  const tones = {
    plain: 'text-fg-muted border-line',
    warn: 'text-warn border-line',
    err: 'text-err border-line',
    gate: 'text-fg-2 border-line-strong',
  };
  return (
    <span title={title} className={`inline-flex items-center gap-1 rounded-[5px] border px-1.5 py-px text-micro ${tones[tone]}`}>
      {children}
    </span>
  );
}

/**
 * The run status. `null` -- no run selected, or the run never recorded this
 * node -- draws NOTHING, so a card never claims a result nobody recorded. The
 * verdicts the canvas has always marked keep their `data-run-badge`.
 */
const BADGED: ReadonlySet<RunNodeStatus> = new Set<RunNodeStatus>(['ok', 'failed', 'running']);
const STATUS_LABEL: Partial<Record<RunNodeStatus, string>> = { blocked: 'Not reached' };
const STATUS_TITLE: Partial<Record<RunNodeStatus, string>> = {
  ok: 'succeeded',
  blocked: 'nothing reached it in the selected run',
};
/** The tile's border per verdict (n8n's green or red ring). Any other status keeps the plain border. */
const RING_CLASS: Partial<Record<RunNodeStatus | 'stale', string>> = {
  ok: 'border-ok',
  failed: 'border-err',
  running: 'border-accent',
  stale: 'border-warn',
};

function FlowNodeCardComponent({ data, selected }: NodeProps) {
  const d = data as unknown as FlowNodeData;
  const { node, agent, hasBody, inHandles, outHandles, typeInfo } = d;
  // LEFT TO RIGHT (the default, or a saved RIGHT): inputs on the left edge, outputs on the right.
  const across = useContext(FlowDirectionContext) === 'RIGHT';
  // THE RUN COMES FROM THE OVERLAY STORE, not from `data`: a status tick must
  // re-render this card without re-laying-out the canvas. Null = no run, or the
  // run never recorded this node -- never a guessed `pending`.
  const run = useNodeRun(node.id);
  // Pointed at by a reference line or chip: lit; every other card dims while one is.
  const pointed = useNodeHighlight(node.id);
  const status = run?.status ?? null;
  // Edited in the page's draft since the run being shown (spec F1); replaces the verdict badge.
  const stale = useNodeStale(node.id) && status !== null;
  // PINNED: previews read this node's saved output instead of running it. `run.pinned` (when the
  // server says so) is the stronger statement: the run being shown really used the pin.
  const pinned = useNodePinned(node.id);
  const pinUsed = run?.pinned === true;
  const actions = useNodeActions();
  const connecting = useConnection((c) => c.inProgress);
  const itemChip = itemChipLabel(run?.items ?? null);
  const attempts = node.kind !== 'subgraph' && (run?.attempts ?? 0) > 1 ? run!.attempts! : null;
  const took = status === 'ok' || status === 'failed' ? formatDuration(run?.startedAt ?? null, run?.completedAt ?? null) : null;
  const Icon = (typeInfo ? GROUP_ICONS[typeInfo.group] : undefined) ?? ICONS[node.kind] ?? Zap;

  // A NOTE carries no execution semantics and has no edges -- it is the author's
  // own annotation, and drawing it as a card with ports would invent a
  // connection the graph forbids.
  if (node.kind === 'note') {
    return (
      <div className={noteCardClass(node.config)} data-note-color={noteColorOf(node.config)} data-note-width={noteWidthOf(node.config)}>
        <div className="flex items-center gap-1.5 text-micro font-semibold text-fg-muted">
          <StickyNote className="h-3 w-3" /> Note
        </div>
        <div className="mt-1 text-mini leading-snug text-fg-2">
          <NoteMarkdown text={String(node.config?.['text'] ?? node.label)} />
        </div>
      </div>
    );
  }

  const ring = stale ? 'stale' : status;
  const ringClass = ring ? RING_CLASS[ring] ?? 'border-line-strong' : 'border-line-strong hover:border-fg-muted';

  // LEFT TO RIGHT the ports sit on the tile's own edges. TOP TO BOTTOM they sit on the
  // whole box, so an output leaves from under the label and no edge runs through the text.
  const ports = (
    <>
      {inHandles.map((h, i) => (
        <Handle
          key={h.id}
          id={h.id}
          type="target"
          position={across ? Position.Left : Position.Top}
          style={across ? { top: `${((i + 1) / (inHandles.length + 1)) * 100}%` } : { left: `${((i + 1) / (inHandles.length + 1)) * 100}%` }}
          className="flow-port !h-[11px] !w-[11px] !border-2 !border-[var(--border-focus)] !bg-bg"
        />
      ))}

      {outHandles.map((h, i) => {
        const left = ((i + 1) / (outHandles.length + 1)) * 100;
        return (
          <span key={h.id}>
            <Handle
              id={h.id}
              type="source"
              position={across ? Position.Right : Position.Bottom}
              style={across ? { top: `${left}%` } : { left: `${left}%` }}
              className={`flow-port !h-[11px] !w-[11px] !border-2 !bg-bg ${
                h.kind === 'error' ? '!border-warn' : '!border-[var(--border-focus)]'
              }`}
            />
            {/* "+": a port with nothing after it, as n8n draws it -- a small box on a short
                stem. Opens the palette pre-wired from THIS port. */}
            {actions.editable && !h.wired && node.kind !== 'attachment' && (
              <span
                className={across
                  ? 'pointer-events-none absolute left-full flex -translate-y-1/2 flex-row items-center'
                  : 'pointer-events-none absolute top-full flex -translate-x-1/2 flex-col items-center'}
                style={across ? { top: `${left}%`, paddingLeft: 6 } : { left: `${left}%`, paddingTop: h.label ? 22 : 6 }}
              >
                <span data-add-stem className={across ? 'h-px w-7 bg-line-strong' : 'h-7 w-px bg-line-strong'} />
                <button
                  type="button"
                  data-add-from={h.id}
                  tabIndex={selected ? 0 : -1}
                  aria-label={`add a node after ${node.id}${h.label ? ` (${h.label})` : ''}`}
                  title="Add a node after this output"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    actions.onAddFrom({ nodeId: node.id, sourceHandle: h.id }, { x: r.left, y: r.bottom + 4 });
                  }}
                  // On a finger: only on the SELECTED card, at screen scale, 44px with a
                  // square hit layer -- see NodeHoverBar.
                  className={`${across ? 'flow-touch-scale-left' : 'flow-touch-scale-top'} nodrag nopan pointer-events-auto relative grid h-5 w-5 place-items-center rounded-[4px] border border-line-strong bg-surface text-fg-2 before:absolute before:-inset-[4px] before:content-[''] hover:border-fg-muted hover:text-fg coarse:h-11 coarse:w-11 ${selected ? '' : 'coarse:hidden'} ${connecting ? 'invisible' : ''}`}
                >
                  <Plus className="h-3 w-3" strokeWidth={2.5} />
                </button>
              </span>
            )}
            {/* THE PORT'S OWN NAME, not its index. `healthy | broken` is what the
                author wrote; "1" is something a reader has to decode. */}
            {h.label && (
              <span
                className={`pointer-events-none absolute whitespace-nowrap rounded-[4px] border border-line bg-surface px-1 py-px font-mono text-micro ${
                  across ? 'left-full ml-2 -translate-y-full' : 'top-full mt-2 -translate-x-1/2'
                } ${h.kind === 'error' ? 'text-warn' : 'text-fg-2'}`}
                style={across ? { top: `${left}%` } : { left: `${left}%` }}
              >
                {h.label}
              </span>
            )}
          </span>
        );
      })}
    </>
  );

  return (
    <div
      data-run-status={status ?? undefined}
      data-reference-highlight={pointed ?? undefined}
      style={{ width: NODE_TILE.width, height: NODE_TILE.height }}
      className={`group/card relative flex flex-col items-center transition-opacity ${
        status === 'skipped' || status === 'blocked' ? 'opacity-60' : ''
      } ${pointed === 'dim' ? 'opacity-40' : ''}`}
    >
      {!across && ports}

      {/* THE TILE: the kind's icon in a square; the verdict is its border and a corner icon. */}
      <div
        data-node-tile
        data-group={typeInfo?.group}
        data-run-ring={ring ?? undefined}
        style={{ width: NODE_TILE.tile, height: NODE_TILE.tile }}
        className={`relative grid shrink-0 place-items-center border-2 bg-surface text-fg-2 transition-colors ${
          node.kind === 'trigger' ? 'rounded-l-[40px] rounded-r-[10px]' : 'rounded-[10px]'
        } ${ringClass} ${status === 'running' && !stale ? 'motion-safe:animate-pulse' : ''} ${
          pointed === 'on' ? 'ring-2 ring-info/60' : selected ? 'ring-2 ring-fg-muted/40 ring-offset-2 ring-offset-bg' : ''
        }`}
      >
        <Icon className="h-10 w-10" strokeWidth={1.5} />
        <NodeHoverBar nodeId={node.id} kind={node.kind} hasBody={hasBody} selected={!!selected} hidden={connecting} />

        {/* AN AGENT STEP WITH FULL ACCESS SAYS SO ON THE TILE, not only in the tooltip. It
            is the one capability `uses` cannot bound, so visibility is the control that is left. */}
        {agent?.access === 'full' && (
          <span title="FULL ACCESS: it may read, write, delete and run commands in its working directory" className="absolute left-1.5 top-1 text-warn">
            <Bot className="h-3.5 w-3.5" aria-label="full access" />
          </span>
        )}
        {(pinned || pinUsed) && (
          <span
            data-pinned-marker={pinUsed ? 'used' : 'pinned'}
            title={pinUsed
              ? 'PINNED: this run used the pinned output instead of running the node'
              : 'PINNED: previews use its saved output instead of running it'}
            className="absolute right-1.5 top-1 text-fg-2"
          >
            <Pin className="h-3.5 w-3.5" aria-label="pinned" />
          </span>
        )}
        {/* HOW THIS NODE ENDED in the run the page is showing: an icon in the corner whose
            word is its accessible name (and is spelled out in the tooltip). Stale -- edited
            since that run -- replaces the verdict. */}
        {stale ? (
          <span data-run-badge="stale" title="Edited since this run: the result shown is out of date until it runs again" className="absolute bottom-1 right-1.5 text-warn">
            <AlertTriangle className="h-4 w-4" aria-label="Stale" />
          </span>
        ) : status !== null && (
          <span
            data-run-badge={BADGED.has(status) ? status : undefined}
            title={status === 'failed' ? run?.error ?? 'failed' : STATUS_TITLE[status]}
            className="absolute bottom-1 right-1.5"
          >
            <StatusWord status={status} label={STATUS_LABEL[status]} iconOnly />
          </span>
        )}

        {across && ports}

        {/* REFERENCE LINES attach here, on the tile's right edge: invisible, not
            connectable, and after the flow ports so those stay the first of their kind. */}
        <Handle id={REFERENCE_SOURCE_HANDLE} type="source" position={Position.Right} isConnectable={false} style={{ top: '35%' }} className="!pointer-events-none !h-1 !w-1 !border-0 !opacity-0" />
        <Handle id={REFERENCE_TARGET_HANDLE} type="target" position={Position.Right} isConnectable={false} style={{ top: '65%' }} className="!pointer-events-none !h-1 !w-1 !border-0 !opacity-0" />
      </div>

      {/* THE LABEL AND A MUTED SUBTITLE UNDER THE TILE, in a block of fixed height, so
          every node is the same `NODE_TILE` box and the layouts line the tiles up. */}
      <div className="mt-1.5 min-h-0 w-full flex-1 overflow-hidden text-center">
        <div data-node-label title={node.label} className="line-clamp-2 break-words text-lead font-medium leading-tight text-fg">
          {node.label}
        </div>
        <div data-node-subtitle title={subtitleOf(d)} className="truncate text-cap leading-tight text-fg-muted">
          {subtitleOf(d)}
        </div>
        {run?.progress && (
          <span data-node-progress className={`inline-block rounded-[5px] border px-1.5 text-micro leading-tight ${run.progress.done === run.progress.total ? 'border-line text-ok' : 'border-line text-fg-2'}`}>
            {run.progress.done}/{run.progress.total}
          </span>
        )}
      </div>

      {/* THE DETAILS, on hover or focus: the verdict as a word, the error, and the chip row. */}
      <div
        role="tooltip"
        className="pointer-events-none invisible absolute left-1/2 top-full z-sticky mt-1 flex w-max max-w-[260px] -translate-x-1/2 flex-col items-start gap-1 rounded-md border border-line bg-surface p-2 opacity-0 shadow-md transition-opacity group-focus-within/card:visible group-focus-within/card:opacity-100 group-hover/card:visible group-hover/card:opacity-100"
      >
        {stale ? (
          <span className="inline-flex items-center gap-1 text-cap text-warn"><AlertTriangle className="h-3 w-3" />Stale</span>
        ) : status !== null && (
          <span className={`inline-flex ${status === 'running' ? 'motion-safe:animate-pulse' : ''}`}>
            <StatusWord status={status} label={STATUS_LABEL[status]} />
          </span>
        )}
        {status === 'failed' && run?.error && <span className="text-micro text-err">{run.error}</span>}

        <div className="flex flex-wrap items-center gap-1">
          <Chip>{typeInfo?.label ?? node.kind}</Chip>
          {itemChip && <Chip title="how many items this node emitted">{itemChip}</Chip>}
          {took && <Chip title="how long it took">{took}</Chip>}
          {(pinned || pinUsed) && (
            <Chip tone="gate">
              <Pin className="h-2.5 w-2.5" />pinned{pinUsed ? ' - used' : ''}
            </Chip>
          )}

          {agent && (
            <Chip
              tone={agent.access === 'full' ? 'warn' : 'plain'}
              title={agent.access === 'full'
                ? 'FULL ACCESS: it may read, write, delete and run commands in its working directory'
                : 'read-only, as the harness defines it'}
            >
              <Bot className="h-2.5 w-2.5" />{agent.access || 'no tier'}
            </Chip>
          )}
          {agent?.cwd && <Chip title={`working directory: ${agent.cwd}`}>cwd</Chip>}

          {/* An opaque box: the body is code in bodies.ts, not data on the canvas.
              Saying so is the two-tier model made visible rather than hidden. */}
          {hasBody && <Chip title="Its body is TypeScript in bodies.ts. Open the node to read or edit it; a save is typechecked and loaded first."><Code2 className="h-2.5 w-2.5" />body</Chip>}

          {node.canFail && (
            <Chip tone="warn" title="Routes its own failure down an error edge instead of aborting the run">
              <AlertTriangle className="h-2.5 w-2.5" />can fail
            </Chip>
          )}
          {node.retry && (
            <Chip title={`On failure it tries again up to ${node.retry.max} more ${node.retry.max === 1 ? 'time' : 'times'}, ${node.retry.waitMs / 1000} s apart, before the failure counts`}>
              <RotateCw className="h-2.5 w-2.5" />retry x{node.retry.max}
            </Chip>
          )}
          {/* Only what the SELECTED RUN recorded, from the overlay store (never `graphToFlow`).
              A first-try success is not news; a subgraph's count is its own policy, not this chip's. */}
          {attempts !== null && (
            <Chip tone="warn" title="The selected run needed more than one attempt at this node">
              {node.retry ? `attempt ${attempts} of ${node.retry.max + 1}` : `attempt ${attempts}`}
            </Chip>
          )}
          {node.credential && <Chip title={`credential: ${node.credential}`}>{node.credential}</Chip>}
        </div>
      </div>
    </div>
  );
}

export default memo(FlowNodeCardComponent);
