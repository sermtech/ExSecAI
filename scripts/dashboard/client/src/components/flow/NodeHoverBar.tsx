import { Copy, ExternalLink, MoreHorizontal, Play, Trash2 } from 'lucide-react';

import { DropdownMenu } from '../DropdownMenu';
import { MENU_ROW } from '../ui/OverflowMenu';
import { useNodeActions } from '../../lib/node-actions';
import type { FlowNodeKind } from '../../lib/types';

// A mouse gets 24px keys; a finger gets 44px ones (Rule H2), each with a square
// hit layer because WebKit hit-tests the rounded shape (ui/AGENTS.md).
const BUTTON =
  "nodrag nopan relative grid h-6 w-6 place-items-center rounded-[5px] text-fg-2 before:absolute before:inset-0 before:content-[''] " +
  'hover:bg-[var(--surface-wash)] hover:text-fg focus-visible:outline focus-visible:outline-2 ' +
  'focus-visible:outline-[var(--border-focus)] coarse:h-11 coarse:w-11';

/**
 * The bar above a card: Run up to here, Open, Duplicate, Delete, and a "..." menu
 * holding the same actions as named rows (n8n's hover bar and its node context menu,
 * canvas slice 7). n8n's Deactivate is not offered: the engine has no such concept.
 *
 * Lives INSIDE the card's DOM (not React Flow's `NodeToolbar`, which portals it
 * away) so tab order is card -> its buttons. It shows on hover, on selection (which
 * is also how a tap shows it on a touch screen) and while a button has focus; its
 * buttons are reachable by Tab only once the card is selected, so an idle graph does
 * not add four tab stops per card. ON A TOUCH SCREEN (`pointer: coarse`) there is no
 * hover, so the bar exists only on the selected card (`coarse:hidden` otherwise) and
 * `flow-touch-scale` undoes the canvas zoom, so its keys are 44px on the glass at any
 * zoom (`flow-touch.css`, fed `--flow-zoom` by `FlowCanvas`). Hidden during a connection drag, or it would sit
 * over the target handle it is being dragged to.
 *
 * What it offers follows what the graph allows: read-only documents get Open (and Run
 * where previews exist), never the trigger's Delete, never Duplicate for a trigger,
 * an attachment or a node whose body is code. `graph-edit` refuses the same cases, so
 * hiding is a courtesy, not the rule.
 */
export default function NodeHoverBar({ nodeId, kind, hasBody, selected, hidden }: {
  nodeId: string;
  kind: FlowNodeKind;
  hasBody: boolean;
  selected: boolean;
  hidden: boolean;
}) {
  const actions = useNodeActions();
  const canRun = actions.canRun && kind !== 'attachment';
  const canDuplicate = actions.editable && kind !== 'trigger' && kind !== 'attachment' && !hasBody;
  const canDelete = actions.editable && kind !== 'trigger';
  const tab = selected ? 0 : -1;
  return (
    <div
      role="toolbar"
      aria-label={`actions for ${nodeId}`}
      data-node-toolbar={nodeId}
      className={`flow-touch-scale absolute bottom-full right-0 z-sticky mb-[7px] flex items-center gap-0.5 rounded-[7px] border border-line bg-bg p-0.5 shadow-md transition-opacity after:absolute after:left-0 after:right-0 after:top-full after:h-[7px] after:content-[''] coarse:gap-2 ${
        hidden ? 'pointer-events-none opacity-0 coarse:hidden'
          : selected ? 'opacity-100'
            : 'pointer-events-none opacity-0 group-hover/card:pointer-events-auto group-hover/card:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 coarse:hidden'
      }`}
    >
      {canRun && (
        <button type="button" tabIndex={tab} className={BUTTON} aria-label="run up to here" title="Run up to here (preview: reads are real, writes are captured)" onClick={() => actions.onRun(nodeId)}>
          <Play className="h-3 w-3" />
        </button>
      )}
      <button type="button" tabIndex={tab} className={BUTTON} aria-label="open node" title="Open the node view" onClick={() => actions.onOpen(nodeId)}>
        <ExternalLink className="h-3 w-3" />
      </button>
      {canDuplicate && (
        <button type="button" tabIndex={tab} className={BUTTON} aria-label="duplicate node" title="Duplicate (same settings, no connections)" onClick={() => actions.onDuplicate(nodeId)}>
          <Copy className="h-3 w-3" />
        </button>
      )}
      {canDelete && (
        <button type="button" tabIndex={tab} className={`${BUTTON} hover:!text-err`} aria-label="delete node" title="Delete this node and its connections" onClick={() => actions.onDelete(nodeId)}>
          <Trash2 className="h-3 w-3" />
        </button>
      )}
      {/* The menu is portalled out of the card, so the bar fading on mouse-out does not hide it. */}
      <DropdownMenu
        title={`Node actions for ${nodeId}`}
        trigger={(
          <button type="button" tabIndex={tab} className={BUTTON} aria-label="more node actions" title="More actions" aria-haspopup="menu">
            <MoreHorizontal className="h-3 w-3" />
          </button>
        )}
      >
        {(close) => (
          <>
            <button type="button" className={`${MENU_ROW} text-fg`} onClick={() => { close(); actions.onOpen(nodeId); }}>Open</button>
            {canDuplicate && <button type="button" className={`${MENU_ROW} text-fg`} onClick={() => { close(); actions.onDuplicate(nodeId); }}>Duplicate</button>}
            {canRun && <button type="button" className={`${MENU_ROW} text-fg`} onClick={() => { close(); actions.onRun(nodeId); }}>Run up to here</button>}
            {canDelete && <button type="button" className={`${MENU_ROW} text-err`} onClick={() => { close(); actions.onDelete(nodeId); }}>Delete</button>}
          </>
        )}
      </DropdownMenu>
    </div>
  );
}
