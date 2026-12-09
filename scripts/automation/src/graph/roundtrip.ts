/**
 * graph -> TypeScript -> graph.
 *
 * The generated module is really imported and really evaluated; the second graph
 * comes out of `workflow(...)` at runtime, not out of a parser. If the two graphs
 * differ, the mapping is lossy and the diff says exactly where.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { Graph } from './schema.ts';
import type { Workflow } from './authoring.ts';
import { toCode } from './codegen.ts';

/**
 * Resolved from THIS FILE, not `process.cwd()`. The generated code imports
 * `../../src/graph/authoring.ts` relative to this directory, so a cwd-relative
 * output path put the files somewhere that import could not resolve -- which is
 * exactly what happened when the core moved into `scripts/automation/`.
 */
const OUT = resolve(import.meta.dirname, '..', '..', '_output', 'roundtrip');

export interface RoundTrip {
  readonly before: Graph;
  readonly after: Graph;
  readonly code: string;
  /** True when regenerating from `after` yields byte-identical source. */
  readonly stable: boolean;
  readonly file: string;
}

export async function roundTrip(graph: Graph, name: string): Promise<RoundTrip> {
  mkdirSync(OUT, { recursive: true });

  const code = toCode(graph);
  const file = resolve(OUT, `${name}.ts`);
  writeFileSync(file, code, 'utf8');

  const module = (await import(pathToFileURL(file).href)) as { default: Workflow };
  const after = module.default.graph;

  return { before: graph, after, code, stable: toCode(after) === code, file };
}
