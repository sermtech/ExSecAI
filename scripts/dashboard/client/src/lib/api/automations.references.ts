/**
 * `POST /automations/:name/references`: which node reads which other node's data.
 *
 * The PARSER stays on the server (the engine's `referencesIn`); the client draws
 * what comes back and reads no `{{ }}` text. `graph` omitted = the saved graph,
 * sent = the unsaved draft, so the lines follow edits. A template with a syntax
 * error answers 422 with the references that DID parse and `partial: true`; that
 * is a normal answer here, not a failure, so it is returned instead of thrown.
 */
import type { FlowGraph } from '../types';
import { ApiError, fetchJSON, idUrl, JSON_HEADERS } from './base';

/** One `{{ }}` reference, located by the setting that holds it. */
export interface ReferenceLink {
  /** The node the data comes from; null when no single node is the source. */
  from: string | null;
  /** The node whose setting holds the reference. */
  to: string;
  /** Config key path: `path`, `conditions[0].left`, `agent.prompt`. */
  setting: string;
  expr: string;
  root: 'node' | 'trigger' | 'previous' | 'item';
  /** False when the loader would refuse it; `problem` says why. */
  upstream: boolean;
  problem: string | null;
}

export interface ReferenceResult {
  references: ReferenceLink[];
  problems: string[];
  /** True when a template failed to parse: `references` holds only the ones that did. */
  partial: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const ROOTS = new Set(['node', 'trigger', 'previous', 'item']);

function isLink(v: unknown): v is ReferenceLink {
  return isRecord(v)
    && (v['from'] === null || typeof v['from'] === 'string')
    && typeof v['to'] === 'string' && typeof v['setting'] === 'string' && typeof v['expr'] === 'string'
    && typeof v['root'] === 'string' && ROOTS.has(v['root'])
    && typeof v['upstream'] === 'boolean'
    && (v['problem'] === null || typeof v['problem'] === 'string');
}

/** Throws on a shape it was not promised: an empty canvas would read as "no references". */
function checked(body: unknown): ReferenceResult {
  if (
    !isRecord(body) || !Array.isArray(body['references']) || !body['references'].every(isLink)
    || !Array.isArray(body['problems']) || body['problems'].some((p) => typeof p !== 'string')
    || typeof body['partial'] !== 'boolean'
  ) {
    throw new Error('POST /automations/:name/references did not answer { references: [{ from, to, setting, expr, root, upstream, problem }], problems: string[], partial }');
  }
  return { references: body['references'], problems: body['problems'], partial: body['partial'] };
}

export async function fetchReferences(name: string, graph?: Pick<FlowGraph, 'nodes' | 'edges'>): Promise<ReferenceResult> {
  try {
    return checked(await fetchJSON<unknown>(idUrl('automations', name, '/references'), {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(graph ? { graph: { nodes: graph.nodes, edges: graph.edges } } : {}),
    }));
  } catch (err) {
    if (err instanceof ApiError && err.status === 422 && err.body?.['partial'] === true) return checked(err.body);
    throw err;
  }
}
