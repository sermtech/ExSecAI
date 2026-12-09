/**
 * The node CATALOG: the registry, the condition operators, the reference roots
 * and the filters, as one plain JSON-able value.
 *
 * The dashboard server must not import this subtree's TypeScript at boot, so
 * `scripts/gen-node-catalog.js` writes this value to
 * `scripts/automation/schema/node-catalog.json` and the server serves the file.
 * A drift test (`test/node-catalog.test.ts`) fails when the file disagrees with
 * what this function builds, so the canvas can never offer a type, operator,
 * reference root or filter the engine would refuse.
 *
 * `agent` is a PSEUDO-type: a config-declared agent step is an untyped `step`
 * carrying `config.agent` (`host/agent-body.ts`), not a registry entry, but the
 * palette lists it beside the model nodes. Its `settings` are empty on purpose:
 * its fields live under `config.agent` and have their own editor, and a form
 * generated from top-level settings would write keys the host never reads.
 *
 * Contract: `docs/plans/2026-09-28-visual-automation-builder-phase3-spec.md`, A.1.
 */

import { LIBRARY, type LibraryFunction } from '../graph/library.ts';
import { conditionOpCatalog, type ConditionOperand } from './conditions.ts';
import { listNodeTypes, type NodeType, type SettingSpec } from './registry.ts';
import { FILTER_ARITY, RESERVED_ROOTS } from './template.ts';

export type CatalogGroup = NodeType['group'];

export interface CatalogType {
  type: string;
  kinds: string[];
  group: CatalogGroup;
  label: string;
  description: string;
  settings: Record<string, { kind: SettingSpec['kind']; required: boolean; label: string; description: string; choices?: string[] }>;
  itemSettings: string[];
  outputs: { mode: 'none' | 'fixed' | 'choices'; fixed?: string[] };
  starter: { kind: string; outputs?: string[]; config: Record<string, unknown> };
}

/** One shared-library function, for the `code` node's picker and form. */
export interface CatalogLibraryFunction {
  name: string;
  label: string;
  description: string;
  group: CatalogGroup;
  uses: string[];
  settings: CatalogType['settings'];
  starter: Record<string, unknown>;
}

export interface NodeCatalog {
  types: CatalogType[];
  library: CatalogLibraryFunction[];
  conditionOps: { op: string; label: string; operand: ConditionOperand }[];
  referenceRoots: string[];
  filters: string[];
}

/** The untyped agent step, listed as a type so the palette needs no special case. */
const AGENT_PSEUDO_TYPE: CatalogType = {
  type: 'agent',
  kinds: ['step'],
  group: 'think',
  label: 'Agent',
  description: 'Run a full agent session (pi or claude-code) with tools, files and the web. Costs real money; the plan shows its harness and access tier.',
  settings: {},
  itemSettings: [],
  outputs: { mode: 'none' },
  // `prompt` is empty because the canvas asks for it. The harness and model come
  // from a `model` attachment wired to the step, which the canvas adds with it.
  starter: { kind: 'step', config: { agent: { access: 'read-only', cwd: null, prompt: '' } } },
};

const catalogSettings = (settings: NodeType['settings']): CatalogType['settings'] =>
  Object.fromEntries(
    Object.entries(settings).map(([key, s]) => [key, {
      kind: s.kind,
      required: s.required,
      label: s.label,
      description: s.description,
      ...(s.choices ? { choices: [...s.choices] } : {}),
    }]),
  );

const catalogLibraryFunction = (f: LibraryFunction): CatalogLibraryFunction => ({
  name: f.name,
  label: f.label,
  description: f.description,
  group: f.group,
  uses: [...f.uses],
  settings: catalogSettings(f.settings),
  starter: JSON.parse(JSON.stringify(f.starter)) as Record<string, unknown>,
});

function catalogType(t: NodeType): CatalogType {
  const start = t.starter();
  return {
    type: t.type,
    kinds: [...t.kinds],
    group: t.group,
    label: t.label,
    description: t.description,
    settings: catalogSettings(t.settings),
    itemSettings: [...(t.itemSettings ?? [])],
    outputs: t.outputs
      ? { mode: t.outputs.mode, ...(t.outputs.fixed ? { fixed: [...t.outputs.fixed] } : {}) }
      : { mode: 'none' },
    starter: {
      kind: start.kind,
      ...(start.outputs ? { outputs: [...start.outputs] } : {}),
      // Cloned through JSON so the catalog never aliases a type's own object.
      config: JSON.parse(JSON.stringify(start.config)) as Record<string, unknown>,
    },
  };
}

export function buildNodeCatalog(): NodeCatalog {
  return {
    types: [...listNodeTypes().map(catalogType), AGENT_PSEUDO_TYPE],
    library: LIBRARY.map(catalogLibraryFunction),
    conditionOps: conditionOpCatalog(),
    referenceRoots: [...RESERVED_ROOTS],
    filters: Object.keys(FILTER_ARITY),
  };
}
