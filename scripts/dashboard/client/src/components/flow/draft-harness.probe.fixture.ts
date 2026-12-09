import type { GraphDraft, NodeProblems, graphWrite } from '../../lib/draft-config';
import type { FlowGraph } from '../../lib/types';

export interface Probe {
  draft: GraphDraft | null;
  graph: FlowGraph;
  problems: Record<string, NodeProblems>;
  /** What the toolbar Save would send. */
  write: () => ReturnType<typeof graphWrite>;
}
export const latest: { current: Probe } = { current: null as unknown as Probe };
