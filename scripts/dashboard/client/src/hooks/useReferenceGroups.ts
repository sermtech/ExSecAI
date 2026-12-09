import { referenceGroups, type ReferenceGroup } from '../lib/references';
import type { AutomationRun, CatalogType, FlowDocument, FlowNode, NodeCatalog } from '../lib/types';
import { useAutomationFiles, useAutomationRuns } from './useAutomations';

/**
 * A function that lists the reference groups for one setting, built lazily: the
 * picker only needs them when it is OPEN, and walking the graph and flattening
 * every recorded output for each of a form's twenty template boxes on every
 * keystroke would be work nobody asked for.
 *
 * It reads `rules/` and `templates/` through `useAutomationFiles`, which is why
 * the callers that never show a picker (no catalog) never call this.
 */
export function useReferenceGroups(
  doc: FlowDocument,
  node: FlowNode,
  run: AutomationRun | null,
  catalog: NodeCatalog,
  type: CatalogType | null,
): { groupsFor: (settingKey: string | null) => ReferenceGroup[]; filesError: string | null } {
  const rules = useAutomationFiles(doc.name, 'rules');
  const templates = useAutomationFiles(doc.name, 'templates');
  const files = [...(rules.data ?? []), ...(templates.data ?? [])].map((f) => f.path);
  const err = rules.error ?? templates.error;
  // `previous.*` resolves only after a live run finished ok; a workflow has no runs of this kind.
  // Approximates the engine's "newest ok run in this slot" (`readPreviousOutputs`): a run recorded
  // in the old task `_output` layout is not read there, a preview never lands in `runs/`.
  const runs = useAutomationRuns(doc.form === 'workflow' ? null : doc.name);
  const hasPreviousRun = (runs.data ?? []).some((r) => r.source === 'live' && r.status === 'complete' && !r.legacy);
  return {
    groupsFor: (settingKey) => referenceGroups({
      graph: doc.graph, nodeId: node.id, settingKey, type, run, files, roots: catalog.referenceRoots, hasPreviousRun,
    }),
    filesError: err instanceof Error ? err.message : null,
  };
}

