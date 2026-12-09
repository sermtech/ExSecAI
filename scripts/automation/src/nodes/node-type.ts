/**
 * What a node TYPE is, and the helpers every type shares.
 *
 * Split from `registry.ts` only to break an import cycle: the registry lists the
 * built-in types (`builtin.ts`), and each type needs `scopeWith` and the setting
 * specs. Types import from here, the registry imports the types, and
 * `registry.ts` re-exports this file so callers see ONE module.
 *
 * A type is the generalisation of what `host/agent-body.ts` does for an agent
 * step: the node's behaviour is fully described by its `config`, so the HOST
 * builds the body and nobody writes code. That is also what lets a canvas offer
 * a form (`settings`) instead of a code editor.
 *
 * Contract: `docs/plans/2026-09-28-visual-automation-builder-phase1-spec.md`, Wave 2.
 */

import type { AutomationCapabilities } from '../graph/define.ts';
import type { Body, Ctx } from '../graph/contracts.ts';
import type { Graph, GraphNode, NodeKind } from '../graph/schema.ts';
import { conditionProblems } from './conditions.ts';
import { schemaProblems } from './json-answer.ts';
import { readPath, relativePathProblem } from './paths.ts';
import { filesIn, type TemplateScope } from './template.ts';

/**
 * How one setting is shaped. Drives load-time validation now and the canvas form
 * later (Phase 3), so a type declares a setting ONCE.
 *
 *   template       a `{{ }}` string, resolved at run time
 *   text           a literal string, never resolved
 *   choice         one of `choices`
 *   number, boolean
 *   conditions     an array of `{left, op, right?}` (see `conditions.ts`)
 *   json-schema    a JSON Schema object (see `json-answer.ts`)
 *   fields         an object of name -> value, values resolved; names are legal
 *                  reference segments so `{{ node.name }}` can read them back
 *   file           a literal path inside the automation folder
 */
export interface SettingSpec {
  readonly kind: 'template' | 'text' | 'choice' | 'number' | 'boolean' | 'conditions' | 'json-schema' | 'fields' | 'file';
  readonly required: boolean;
  readonly label: string;
  readonly description: string;
  readonly choices?: readonly string[];
}

/** Setting kinds whose values are scanned for `{{ }}` references at load. */
export const TEMPLATED_KINDS: readonly SettingSpec['kind'][] = ['template', 'fields', 'conditions'];

export interface NodeEnv {
  /** The run's capabilities, built from the EFFECTIVE `uses` (declared + derived). */
  readonly caps: AutomationCapabilities;
  /** Data-root-relative, forward slashes, e.g. `AUTOMATIONS/inbox-triage`. */
  readonly automationDir: string;
  /** Data-root-relative folder of THIS run. */
  readonly runDir: string;
  readonly timeZone: string;
  readonly now: () => Date;
  /** The previous run's outputs. Absent until a run history exists: `previous.*` then throws. */
  readonly previous?: Readonly<Record<string, unknown>>;
  /** The backend `caps.llm` runs on; what `llm:<backend>` is derived from. */
  readonly llmBackend: string;
  /**
   * Register work to do ONLY after the whole run succeeded (a cursor advance).
   * The host runs these after `execute` returns; a preview collects and never
   * runs them, so a preview cannot advance a cursor.
   */
  readonly onRunSuccess: (fn: () => Promise<void>) => void;
  /**
   * Read-modify-write of the automation's state, SERIALIZED across the whole run.
   * `caps.state` is a whole-object read and a whole-object write, and the executor
   * runs ready nodes concurrently, so two nodes doing their own read-then-write
   * lose one update (the second write carries the first read's copy). Every
   * ledger and seen-set write goes through here instead.
   *
   * The mutator gets the current state and returns the state to write; returning
   * `undefined` means "no change" and writes nothing. Resolves to the state as it
   * stands afterwards. A mutator that throws writes nothing and does not stall
   * the queue for later callers.
   */
  readonly updateState: (
    mutator: (current: Record<string, unknown>) => Record<string, unknown> | undefined | Promise<Record<string, unknown> | undefined>,
  ) => Promise<Record<string, unknown>>;
  /**
   * A data-root-relative path -> the absolute filesystem path, for the one caller
   * that must hand a real path to a program (`google --attach`). Refuses an
   * escape from the data root. The host passes it in because this subtree may not
   * import the containment rule (`scripts/core/safe-path.js#resolveWithin`).
   */
  readonly resolveDataPath: (relPath: string) => string;
}

/** The part of `NodeEnv` the CALLER supplies; the loader adds the rest (it owns `caps` and the data root). */
export type NodeEnvInput = Omit<NodeEnv, 'caps' | 'automationDir' | 'updateState' | 'resolveDataPath'>;

export interface NodeType {
  readonly type: string;
  readonly kinds: readonly NodeKind[];
  readonly group: 'read' | 'logic' | 'think' | 'act' | 'report';
  readonly label: string;
  readonly description: string;
  /** Every key `config` may hold. The validator refuses any other. */
  readonly settings: Readonly<Record<string, SettingSpec>>;
  /**
   * Setting keys whose templates run with `item` bound to an element THIS node
   * supplies (`filter` tests each list element). Elsewhere `item` is legal only
   * inside a loop body, which the loader checks.
   */
  readonly itemSettings?: readonly string[];
  /**
   * How this type's node `outputs` (port names) are decided. Absent: the node has
   * no named ports. `fixed`: exactly `fixed`, in order (`if`, `for-each`).
   * `choices`: the author's own list, one port per choice (`decide`). The canvas
   * reads it from the catalog; `validate` remains the enforcement.
   */
  readonly outputs?: { readonly mode: 'fixed' | 'choices'; readonly fixed?: readonly string[] };
  /**
   * What a freshly added node of this type holds: its kind, its outputs when it
   * has ports, and a `config` with every required setting present. A value that
   * would fail validation is allowed only where the canvas must ASK the author
   * (an empty prompt, an empty message); the canvas asks before adding.
   */
  starter(): { readonly kind: NodeKind; readonly outputs?: readonly string[]; readonly config: Readonly<Record<string, unknown>> };
  /** One short phrase for the plan ("for-each over {{ x }}"). */
  summary?(node: GraphNode): string;
  /** Type-specific problems, beyond the shared setting checks. */
  validate(node: GraphNode, graph: Graph): string[];
  /** The outward actions this node's configuration performs. */
  actions(node: GraphNode, llmBackend: string): readonly string[];
  build(node: GraphNode, graph: Graph, env: NodeEnv): Body;
}

export { relativePathProblem };

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/**
 * Shared shape check for a typed node's `config`: unknown keys, missing required
 * keys and wrong basic shapes, each naming node and key. Deep checks of
 * conditions and schemas are delegated to the modules that own those formats.
 */
export function settingsProblems(node: GraphNode, type: NodeType): string[] {
  const problems: string[] = [];
  const at = (key: string): string => `node "${node.id}" (type ${type.type}) setting "${key}"`;
  const config = node.config ?? {};
  const known = Object.keys(type.settings);

  for (const key of Object.keys(config)) {
    if (!Object.hasOwn(type.settings, key)) {
      problems.push(`node "${node.id}" (type ${type.type}) has unknown setting "${key}" (known: ${known.join(', ') || 'none'})`);
    }
  }

  for (const [key, spec] of Object.entries(type.settings)) {
    if (!Object.hasOwn(config, key)) {
      if (spec.required) problems.push(`${at(key)} is required (${spec.label})`);
      continue;
    }
    const value = config[key];
    switch (spec.kind) {
      case 'template':
      case 'text':
        if (typeof value !== 'string') problems.push(`${at(key)} must be a string`);
        else if (spec.required && value.trim() === '') problems.push(`${at(key)} must not be empty`);
        break;
      case 'choice':
        if (typeof value !== 'string' || !(spec.choices ?? []).includes(value)) {
          problems.push(`${at(key)} must be one of ${(spec.choices ?? []).join(', ')}`);
        }
        break;
      case 'number':
        if (typeof value !== 'number' || !Number.isFinite(value)) problems.push(`${at(key)} must be a number`);
        break;
      case 'boolean':
        if (typeof value !== 'boolean') problems.push(`${at(key)} must be true or false`);
        break;
      case 'conditions':
        problems.push(...conditionProblems(value, at(key)));
        break;
      case 'json-schema':
        if (!isRecord(value)) problems.push(`${at(key)} must be a JSON Schema object`);
        else problems.push(...schemaProblems(value).map((p) => `${at(key)}: ${p}`));
        break;
      case 'fields': {
        if (!isRecord(value)) {
          problems.push(`${at(key)} must be an object of name -> value`);
          break;
        }
        const names = Object.keys(value);
        if (names.length === 0) problems.push(`${at(key)} needs at least one field`);
        for (const name of names) {
          if (!FIELD_NAME.test(name)) {
            problems.push(`${at(key)} has field name "${name}", which a {{ reference }} could not read back (letters, digits, "_" and "-", starting with a letter or "_")`);
          }
        }
        break;
      }
      case 'file': {
        if (typeof value !== 'string') {
          problems.push(`${at(key)} must be a path string`);
          break;
        }
        const p = relativePathProblem(value);
        if (p !== null) problems.push(`${at(key)} ${p}`);
        break;
      }
    }
  }
  return problems;
}

/** `TemplateScope` for a node about to run. `files` are the `file "x"` texts already read. */
export function scopeFor(ctx: Ctx, env: NodeEnv, files: Record<string, string>): TemplateScope {
  return {
    trigger: ctx.event.payload,
    nodes: ctx.upstream,
    ...(ctx.loop ? { item: ctx.loop.item } : {}),
    ...(env.previous ? { previous: env.previous } : {}),
    now: env.now(),
    timeZone: env.timeZone,
    files,
    account: env.caps.account,
    paths: { run: env.runDir, automation: env.automationDir },
  };
}

/**
 * `scopeFor` plus the pre-reading of every `file "x"` the given settings name.
 * The resolver never touches a filesystem; the read goes through `caps.file`, so
 * it is bounded by the data root and by the `file:read` the registry derived.
 * Pass every templated value the node is about to resolve.
 */
export async function scopeWith(ctx: Ctx, env: NodeEnv, ...templated: unknown[]): Promise<TemplateScope> {
  const files: Record<string, string> = {};
  for (const f of new Set(filesIn(templated))) {
    // A missing file names itself: a blank rules or voice text must never reach a prompt as "".
    const target = readPath(env, f, `file "${f}"`);
    try {
      files[f] = await env.caps.file.read(target);
    } catch (err) {
      throw new Error(`file "${f}" could not be read (${target}): ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
  }
  return scopeFor(ctx, env, files);
}
