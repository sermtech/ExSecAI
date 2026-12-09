import { useEffect, useMemo, useState, type ComponentProps } from 'react';

import FlowInspector from './FlowInspector';
import {
  commitDraft, graphWrite, materialize, patchNode, unsavedNodeIds,
  type GraphDraft, type NodeEditing,
} from '../../lib/draft-config';
import { latest } from './draft-harness.probe.fixture';

/**
 * A stand-in for the PAGE, for tests of the panels: it holds the single graph
 * draft exactly as `AutomationsPage` does (`commitDraft` / `materialize`) and
 * hands the inspector the same `NodeEditing`. The panels have no Save of their
 * own, so a test reads what the toolbar Save WOULD send from `latest.current`.
 */
const NONE = {};

export function Harness(props: Omit<ComponentProps<typeof FlowInspector>, 'edits'>) {
  const { doc, catalog } = props;
  const [draft, setDraft] = useState<GraphDraft | null>(null);
  const topology = draft?.graph ?? doc.graph;
  const patches = draft?.patches ?? NONE;
  const m = useMemo(() => materialize(topology, patches, catalog), [topology, patches, catalog]);
  const edits: NodeEditing = {
    base: topology,
    patches,
    onPatch: (id, change) => setDraft((cur) => commitDraft(cur, { patches: patchNode(cur?.patches ?? NONE, id, change) }, doc, catalog)),
    problems: m.problems,
    unsaved: unsavedNodeIds(doc.graph, draft),
  };
  // After render, like anything that reads the result: tests look at it once the act() has flushed.
  useEffect(() => {
    latest.current = {
      draft,
      graph: m.graph,
      problems: m.problems,
      write: () => graphWrite(doc, m.graph, draft?.baseMtimeMs ?? doc.mtimeMs),
    };
  });
  return <FlowInspector {...props} doc={{ ...doc, graph: m.graph }} edits={edits} />;
}
