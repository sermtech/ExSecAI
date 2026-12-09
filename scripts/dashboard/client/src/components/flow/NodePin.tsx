import { useState } from 'react';
import { Pin, PinOff } from 'lucide-react';

import { useAutomationPins, usePinNode, useUnpinNode } from '../../hooks/useAutomationPins';
import { nodeOutput } from '../../lib/flow-run';
import type { AutomationRun, FlowNode } from '../../lib/types';

/** Kinds whose output is a port choice or a stream, not one value (server: `UNPINNABLE_KINDS`). */
const UNPINNABLE = new Set(['branch', 'loop', 'subgraph']);

/**
 * PIN CONTROL for the node view's Output pane (Slice F2).
 *
 * A pin says "in a PREVIEW, do not run this node; use this value". It is stored
 * beside the previews on the server, so it is NOT a graph edit: it never joins the
 * page's draft, never rides Save, and a live run never reads it. The copy below says
 * so, because a pinned value that looked like part of the automation would be
 * trusted as such.
 *
 * Pin takes the value from the run the page has selected (the server refuses a
 * cut snapshot); Edit lets the owner change the pinned JSON by hand.
 */
export default function NodePin({ automationName, node, run }: {
  automationName: string;
  node: FlowNode;
  run: AutomationRun | null;
}) {
  const pins = useAutomationPins(automationName);
  const pin = usePinNode();
  const unpin = useUnpinNode();
  if (UNPINNABLE.has(node.kind)) return null;

  const pinned = pins.data?.[node.id];
  const entry = nodeOutput(run, node.id);
  const canPinRun = run !== null && entry !== null && entry.outcome === 'ok' && 'output' in entry;

  return (
    <div className="mb-3 rounded-lg border border-line p-2.5 text-mini">
      <div className="flex flex-wrap items-center gap-2">
        {pinned ? (
          <>
            <span className="inline-flex items-center gap-1 rounded-[4px] border border-line-strong px-1.5 py-0.5 font-semibold text-fg">
              <Pin className="h-3 w-3" />Pinned
            </span>
            <span className="text-fg-muted">
              {pinned.source ? <>from run <span className="font-mono">{pinned.source.runId}</span></> : 'typed by hand'}
            </span>
            <button
              type="button"
              onClick={() => unpin.mutate({ name: automationName, nodeId: node.id })}
              disabled={unpin.isPending}
              className="relative before:absolute before:-inset-px before:content-[''] fine:min-h-6 coarse:min-h-11 ml-auto inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 hover:bg-[var(--surface-wash)] disabled:opacity-50"
            >
              <PinOff className="h-3 w-3" />Unpin
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={!canPinRun || pin.isPending}
            title={canPinRun ? undefined : 'Select a run in which this node finished ok'}
            onClick={() => run && pin.mutate({ name: automationName, nodeId: node.id, input: { runId: run.runId } })}
            className="relative before:absolute before:-inset-px before:content-[''] fine:min-h-6 coarse:min-h-11 inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 hover:bg-[var(--surface-wash)] disabled:opacity-50"
          >
            <Pin className="h-3 w-3" />Pin this output
          </button>
        )}
      </div>
      <p className="mt-1.5 leading-relaxed text-fg-muted">
        Previews skip this node and use the pinned value instead. Live runs ignore pins, and a pin is not saved in the graph.
      </p>
      {pinned && (
        <PinEditor
          key={pinned.pinnedAt}
          initial={pinned.value}
          busy={pin.isPending}
          onSave={(value) => pin.mutate({ name: automationName, nodeId: node.id, input: { value } })}
        />
      )}
    </div>
  );
}

/** The pinned value as editable JSON. Save is disabled until the text parses. */
function PinEditor({ initial, busy, onSave }: { initial: unknown; busy: boolean; onSave: (value: unknown) => void }) {
  const original = JSON.stringify(initial, null, 2);
  const [text, setText] = useState(original);
  let parsed: { ok: true; value: unknown } | { ok: false; message: string };
  try {
    parsed = { ok: true, value: JSON.parse(text) };
  } catch (err) {
    parsed = { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
  return (
    <div className="mt-2">
      <textarea
        aria-label="pinned value (JSON)"
        value={text}
        onChange={(e) => setText(e.target.value)}
        spellCheck={false}
        rows={8}
        className="w-full rounded-md border border-line bg-[var(--surface-wash)] p-2 font-mono text-micro coarse:text-lead"
      />
      <div className="mt-1 flex items-center gap-2">
        <button
          type="button"
          disabled={!parsed.ok || text === original || busy}
          onClick={() => parsed.ok && onSave(parsed.value)}
          className="relative before:absolute before:-inset-px before:content-[''] fine:min-h-6 coarse:min-h-11 rounded-md border border-line px-2 py-1 hover:bg-[var(--surface-wash)] disabled:opacity-50"
        >
          Save pinned value
        </button>
        {!parsed.ok && <span role="alert" className="text-err">Not valid JSON: {parsed.message}</span>}
      </div>
    </div>
  );
}
