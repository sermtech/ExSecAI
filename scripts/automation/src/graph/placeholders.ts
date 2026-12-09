/**
 * Placeholders: the values a template ships with that its owner must replace.
 *
 * A template marks each one `CHANGE-ME...`. This is the ONE function that finds
 * them, so the plan printer, `plan-automation.js --json` and every panel that warns
 * about them read the same answer. Pure: no I/O.
 *
 * A `conditions` setting is skipped on purpose. Templates guard against their own
 * placeholder (`{left: "{{ settings.id }}", op: "notContains", right: "CHANGE-ME"}`),
 * and that literal is a comparison that stays forever, not a value to fill in.
 */

import type { Graph } from './schema.ts';

export const PLACEHOLDER_MARK = 'CHANGE-ME';

export interface Placeholder {
  readonly node: string;
  readonly label: string;
  /** The setting path inside the node's config: `calendarId`, `a.b[1]`. */
  readonly setting: string;
  readonly value: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function walk(value: unknown, path: string, out: { setting: string; value: string }[]): void {
  if (typeof value === 'string') {
    if (value.includes(PLACEHOLDER_MARK)) out.push({ setting: path, value });
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => walk(v, `${path}[${i}]`, out));
  } else if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (path === '' && k === 'conditions') continue;
      walk(v, path === '' ? k : `${path}.${k}`, out);
    }
  }
}

export function graphPlaceholders(graph: Pick<Graph, 'nodes'>): Placeholder[] {
  const found: Placeholder[] = [];
  for (const n of graph.nodes) {
    const hits: { setting: string; value: string }[] = [];
    walk(n.config, '', hits);
    for (const h of hits) found.push({ node: n.id, label: n.label, ...h });
  }
  return found;
}
