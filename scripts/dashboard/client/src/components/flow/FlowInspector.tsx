import { Link } from 'react-router-dom';
import type { Node } from '@xyflow/react';
import { Bot, Code2, FileJson, Info, Lock, SquarePen } from 'lucide-react';

import ModelPicker from '../ModelPicker';
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea';
import { useModels } from '../../hooks/useModels';
import {
  canRetry, descriptorOf, formOf, isAgentStep, mergedForm, NOTE_DEFAULTS, nestedConfigKeys, RETRY_MAX_TRIES, scalarConfigKeys, typeOfNode,
  type NodeEditing, type NodePatch,
} from '../../lib/draft-config';
import { type FlowNodeData } from '../../lib/flow-graph';
import type {
  AgentHarnessInfo, AutomationRun, FlowConfigDescriptor, FlowDocument, FlowNode, NodeCatalog,
} from '../../lib/types';
import { INPUT } from './shared';
import { TouchCheckbox } from '../ui/TouchCheckbox';
import { NOTE_COLORS, NOTE_SWATCH_CLASS } from '../../lib/note-style';
import TypedSettings, { AgentPromptField, ChoicesEditor } from './TypedSettings';

/**
 * The right-hand panel: what this node is, what it may do, and -- on a SPLIT
 * automation -- what you may change about it.
 *
 * WHAT IS EDITABLE IS DECIDED BY THE SERVER, never re-derived here. `editable`
 * arrives on the document and the same rule is enforced again on the write path,
 * because a module automation's wiring is TypeScript and honouring `editable`
 * only in the client would be a guarantee the runtime does not keep.
 *
 * Everything else keeps the stage-2 rendering: a VALUE WITH A LOCK and the
 * reason beside it, never a disabled input. A greyed-out select reads as
 * "temporarily unavailable"; a value with a reason reads as what it is.
 *
 * SCOPE. Only an AGENT STEP's configuration is editable, which is the exact
 * thing the split form was invented for -- its settings are data in the graph
 * rather than literals inside a function. Topology (ids, kinds, nodes, edges)
 * and `uses` are deliberately not: a node id keys the bodies, the `ctx.inputs`
 * map and the idempotency key, and `uses` is permission-bearing.
 */

function Section({ title, right, children }: {
  title: string;
  right?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="mb-5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h4 className="text-cap font-semibold text-fg-2">{title}</h4>
        {right}
      </div>
      {children}
    </div>
  );
}

function Row({ k, v, title }: { k: string; v: React.ReactNode; title?: string }) {
  return (
    <div className="grid grid-cols-[104px_1fr] items-baseline gap-x-3 gap-y-1.5 py-0.5">
      <dt className="text-mini text-fg-muted">{k}</dt>
      <dd className="break-words text-cap text-fg" title={title}>{v}</dd>
    </div>
  );
}

/** A labelled control, laid out on the same two-column grid as a `Row`. */
function Field({ k, hint, children }: { k: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[104px_1fr] items-start gap-x-3 gap-y-1.5 py-0.5">
      <span className="pt-1.5 text-mini text-fg-muted">{k}</span>
      <div className="min-w-0">
        {children}
        {hint && <p className="mt-1 text-micro leading-snug text-fg-muted">{hint}</p>}
      </div>
    </div>
  );
}

/** `History (days)` -- the descriptor's label and unit, or the raw key. */
function fieldLabel(key: string, d: FlowConfigDescriptor | undefined): string {
  return `${d?.label ?? key}${d?.unit ? ` (${d.unit})` : ''}`;
}

const NONE = <span className="text-fg-muted">-</span>;

const PANEL = 'flex h-full flex-col overflow-auto border-l border-line bg-surface p-4';

const NOTE = 'flex items-start gap-2 rounded-lg border border-line bg-[var(--surface-wash)] p-2.5 text-mini leading-relaxed text-fg-2';

/**
 * The way OUT of this page and into the one that can change a workflow.
 *
 * This panel told the reader that a workflow is "edited on the Workflows page"
 * and gave no way to reach it. That was survivable while the sidebar carried a
 * second entry; with one door onto both surfaces it would leave the sentence
 * naming a page nothing links to.
 *
 * `doc.name` on a workflow document is the workflow's `id` -- the route accepts
 * an id OR a folder, since `workflow-service.js#_resolveDir` tries both -- so it
 * goes into the path unchanged.
 */
function WorkflowEditorLink({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <Link
      to={`/workflows/${encodeURIComponent(name)}`}
      className="font-medium text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent"
    >
      {children}
    </Link>
  );
}

export default function FlowInspector({
  doc, selected, harnesses, bodyProblem = null, edits, bodyIds, catalog, run = null, unsavedDraft,
}: {
  doc: FlowDocument;
  selected: Node | null;
  harnesses: AgentHarnessInfo[] | undefined;
  /**
   * Why the body outline may be INCOMPLETE (a spread or computed key in
   * `bodies.ts`, or the file could not be read). When set, a node with no known
   * body is reported as unknown -- never as "carries no work".
   */
  bodyProblem?: string | null;
  /**
   * The page's single graph draft, as the editors see it. EVERY edit here is a
   * touch on that draft (`edits.onPatch`); this panel has no Save of its own --
   * the toolbar Save writes the topology and every node's settings at once, so
   * selecting another node can never drop an edit.
   */
  edits: NodeEditing;
  /**
   * Node ids the page's parsed outline says have a body. `null` = still loading;
   * absent = the caller has no outline (tests), so the canvas snapshot is used.
   */
  bodyIds?: ReadonlySet<string> | null;
  /**
   * The typed-node catalog. `undefined` = the caller has none (typed nodes keep
   * the value-only editing); `null` = it is still loading or failed, which a
   * typed node says rather than guessing its form.
   */
  catalog?: NodeCatalog | null;
  /** The run or preview the reference picker reads field paths from. */
  run?: AutomationRun | null;
  /**
   * The canvas holds an unsaved topology draft. `doc.graph` is then the draft
   * (so a node added there opens here), while `doc.effectiveUses` is still the
   * SAVED file's -- the server derives it, and the client must not recompute it.
   */
  unsavedDraft?: boolean;
}) {
  if (!selected) return <DocumentPanel doc={doc} unsavedDraft={unsavedDraft} />;

  // THE LIVE NODE, not `selected.data`. The canvas built that data from the
  // document as it was when the node was clicked, so after a push it is a
  // snapshot of the previous file -- and an editor seeded from it would be
  // showing values that are no longer on disk.
  const node = doc.graph.nodes.find((n) => n.id === selected.id);
  if (!node) {
    return (
      <div className={PANEL}>
        <p className={NOTE}>
          <Info className="mt-px h-3.5 w-3.5 shrink-0" />
          <span className="font-mono">{selected.id}</span> is no longer in this graph. Someone edited the
          file while it was selected.
        </p>
      </div>
    );
  }

  return (
    <NodePanel
      // A REMOUNT, not a reset in an effect. `react-hooks/set-state-in-effect`
      // is a real lint error here and an effect would paint the previous node's
      // values for a frame first.
      key={node.id}
      doc={doc}
      node={node}
      // THE LIVE OUTLINE, when the page has one. `selected.data` is React Flow's
      // snapshot from the moment of the click, and a click that landed before
      // bodies.ts loaded said "no body" for a node that has one. `null` means the
      // outline is still loading; only a caller with no outline at all (a unit
      // test) falls back to the snapshot.
      hasBody={bodyIds === null ? 'loading'
        : bodyIds !== undefined ? bodyIds.has(node.id)
          : (selected.data as unknown as FlowNodeData).hasBody}
      bodyProblem={bodyProblem}
      edits={edits}
      harnesses={harnesses}
      catalog={catalog}
      run={run}
    />
  );
}

function NodePanel({ doc, node, hasBody, bodyProblem, edits, harnesses, catalog, run }: {
  doc: FlowDocument;
  node: FlowNode;
  hasBody: boolean | 'loading';
  bodyProblem: string | null;
  edits: NodeEditing;
  harnesses: AgentHarnessInfo[] | undefined;
  catalog: NodeCatalog | null | undefined;
  run: AutomationRun | null;
}) {
  // A typed node's catalog entry. An `undefined` catalog means none was supplied,
  // so the legacy value-only editing applies; a catalog that lacks the type is
  // said, not papered over.
  const typeInfo = typeOfNode(node, catalog);
  const typedLoading = node.type !== undefined && catalog === null;
  const typedUnknown = node.type !== undefined && !!catalog && typeInfo === null;
  const { models } = useModels();

  // WHAT THE EDITOR SHOWS is the draft topology's form with the touched fields
  // over it -- not the materialized node, which cannot hold a half-typed value.
  const baseNode = edits.base.nodes.find((n) => n.id === node.id) ?? node;
  const v = mergedForm(formOf(baseNode, edits.base, typeInfo), edits.patches[node.id]);
  const found = edits.problems[node.id];
  const unsaved = edits.unsaved.has(node.id);

  const agent = isAgentStep(node);
  const scalarKeys = scalarConfigKeys(node);
  const nestedKeys = nestedConfigKeys(node);
  // NOT gated on `agent` any more. It was, and the owner's only deployed
  // automation has no agent step at all -- so a canvas that advertised itself as
  // editable offered zero controls across all fourteen of its nodes.
  const editing = doc.editable && doc.uses !== null;
  const tiers = harnesses?.find((h) => h.harness === v.harness)?.tiers;
  const tier = tiers?.find((t) => t.access === v.access);

  const typedProblems = found?.typed ?? {};
  const choicesRefusal = found?.choices ?? null;
  const set = (patch: NodePatch) => edits.onPatch(node.id, patch);
  const setConfig = (key: string, value: string | boolean) => set({ config: { [key]: value } });

  return (
    <div className={PANEL}>
      <Section
        title="Node"
        right={editing ? (
          <div className="flex items-center gap-1.5">
            {editing && unsaved && (
              <span
                title="Not saved yet. The Save button in the toolbar saves every change on this automation at once."
                className="rounded-[4px] border border-line px-1.5 py-0.5 text-micro font-semibold text-warn"
              >
                Unsaved
              </span>
            )}
          </div>
        ) : undefined}
      >
        {editing && unsaved && (
          <p className="mb-2 text-micro leading-snug text-fg-muted">
            Not saved yet. The Save button in the toolbar saves every change on this automation at once.
          </p>
        )}
        <dl>
          <Row k="id" v={<span className="font-mono">{node.id}</span>} />
          <Row k="kind" v={<span className="font-mono">{node.kind}</span>} />
          {editing
            ? <Field k="label">
                <input
                  aria-label="node label"
                  className={INPUT}
                  value={v.label}
                  onChange={(e) => set({ label: e.target.value })}
                />
              </Field>
            : <Row k="label" v={node.label} />}
          {node.outputs && <Row k="outputs" v={<span className="font-mono">{node.outputs.join(' | ')}</span>} />}
          <Row k="can fail" v={node.canFail ? 'yes -- routes to an error edge' : 'no -- a failure stops the run'} />
          {node.credential && <Row k="credential" v={<span className="font-mono">{node.credential}</span>} />}
        </dl>
      </Section>

      {canRetry(node) && (editing || node.retry) && (
        <Section title="On failure">
          {editing ? (
            <div className="space-y-2">
              <Field
                k="retry"
                hint="Extra tries after the first failure. A node that is not safe to repeat (a write, a send) is refused when the automation loads."
              >
                <select
                  aria-label="retry"
                  className={INPUT}
                  value={v.retryMax}
                  onChange={(e) => set({ retryMax: e.target.value })}
                >
                  <option value="0">off</option>
                  {Array.from({ length: RETRY_MAX_TRIES }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={String(n)}>{n} extra {n === 1 ? 'try' : 'tries'}</option>
                  ))}
                </select>
              </Field>
              {v.retryMax !== '0' && (
                <Field k="wait (s)" hint="Pause between tries, 0 to 60 seconds.">
                  <input
                    // `type="text"`, as the configuration boxes: a number input reports an empty
                    // string for every invalid keystroke, so the refusal could not name it.
                    aria-label="retry wait seconds"
                    className={INPUT}
                    value={v.retryWaitSec}
                    onChange={(e) => set({ retryWaitSec: e.target.value })}
                  />
                </Field>
              )}
              {found?.retry && (
                <p className="rounded-lg border border-err/30 bg-err/10 p-2.5 text-mini leading-relaxed text-err">
                  {found.retry}
                </p>
              )}
            </div>
          ) : (
            <dl>
              <Row
                k="retry"
                v={node.retry
                  ? `${node.retry.max} extra ${node.retry.max === 1 ? 'try' : 'tries'}, ${node.retry.waitMs / 1000} s apart`
                  : 'off'}
              />
            </dl>
          )}
        </Section>
      )}

      {typeInfo && catalog && v.typed && (
        <Section title="Settings">
          <TypedSettings
            doc={doc}
            node={node}
            type={typeInfo}
            catalog={catalog}
            run={run}
            form={v.typed}
            onChange={(typed) => set({ typed })}
            problems={typedProblems}
            editing={editing}
          />
          {v.outputs !== null && (
            <div className="mt-3">
              <div className="mb-1 text-mini text-fg-muted">Choices</div>
              {editing ? (
                <ChoicesEditor choices={v.outputs} onChange={(outputs) => set({ outputs })} refusal={choicesRefusal} />
              ) : (
                <p className="font-mono text-cap text-fg">{v.outputs.map((c) => c.text).join(' | ')}</p>
              )}
            </div>
          )}
        </Section>
      )}

      {typedLoading && (
        <Section title="Settings">
          <p className={NOTE}>
            <Info className="mt-px h-3.5 w-3.5 shrink-0" />
            <span>Loading the node catalog; a <span className="font-mono">{node.type}</span> node&apos;s settings are drawn from it.</span>
          </p>
        </Section>
      )}

      {typedUnknown && (
        <p className={`mb-4 ${NOTE}`}>
          <Info className="mt-px h-3.5 w-3.5 shrink-0" />
          <span>The catalog has no node type <span className="font-mono">{node.type}</span>, so its settings are shown as plain values.</span>
        </p>
      )}

      {editing && node.kind === 'note' && (
        <Section title="Note">
          <div className="space-y-2">
            <Field k="text" hint="Markdown: **bold**, *italic*, `code`, [link](https://...), lists, quotes. Raw HTML shows as text.">
              <AutoGrowTextarea
                aria-label="config text"
                className={`${INPUT} leading-relaxed`}
                minHeight={80}
                maxHeight={320}
                value={String(v.config['text'] ?? '')}
                onChange={(next) => setConfig('text', next)}
              />
            </Field>
            <Field k="color">
              <div role="radiogroup" aria-label="note color" className="flex items-center gap-1.5 pt-1">
                {NOTE_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    role="radio"
                    aria-checked={v.config['color'] === c}
                    aria-label={`color ${c}`}
                    title={c}
                    onClick={() => setConfig('color', c)}
                    className={`h-5 w-5 rounded-full ${NOTE_SWATCH_CLASS[c]} ${
                      v.config['color'] === c ? 'ring-2 ring-fg ring-offset-2 ring-offset-surface' : 'opacity-70 hover:opacity-100'
                    }`}
                  />
                ))}
              </div>
            </Field>
            <Field k="width">
              <select
                aria-label="config width"
                className={INPUT}
                value={String(v.config['width'] ?? NOTE_DEFAULTS['width'])}
                onChange={(e) => setConfig('width', e.target.value)}
              >
                <option value="narrow">narrow (230px)</option>
                <option value="normal">normal (320px)</option>
                <option value="wide">wide (460px)</option>
              </select>
            </Field>
          </div>
        </Section>
      )}

      {!typeInfo && !typedLoading && !(editing && node.kind === 'note') && (scalarKeys.length > 0 || nestedKeys.length > 0) && (
        <Section title="Configuration">
          {editing ? (
            <div className="space-y-2">
              {scalarKeys.map((k) => {
                const original = (node.config ?? {})[k];
                const value = v.config[k];
                const d = descriptorOf(node, k);
                const text = typeof value === 'string' ? value : String(value);
                if (typeof original === 'boolean') {
                  return (
                    <Field k={fieldLabel(k, d)} hint={d?.description} key={k}>
                      <TouchCheckbox
                        aria-label={'config ' + k}
                        className="mt-0.5"
                        checked={Boolean(value)}
                        onChange={(next) => setConfig(k, next)}
                      />
                    </Field>
                  );
                }
                // A DECLARED LIST IS A SELECT. Its options are the declared
                // choices only; a current value outside them cannot load (the
                // parser refuses it), so it never needs an extra option here.
                if (d?.choices) {
                  return (
                    <Field k={fieldLabel(k, d)} hint={d.description} key={k}>
                      <select
                        aria-label={'config ' + k}
                        className={INPUT}
                        value={text}
                        onChange={(e) => setConfig(k, e.target.value)}
                      >
                        {original === null && <option value="">not set</option>}
                        {d.choices.map((c) => <option key={String(c)} value={String(c)}>{String(c)}</option>)}
                      </select>
                    </Field>
                  );
                }
                if (d?.multiline) {
                  return (
                    <Field k={fieldLabel(k, d)} hint={d.description} key={k}>
                      <AutoGrowTextarea
                        aria-label={'config ' + k}
                        className={`${INPUT} leading-relaxed`}
                        minHeight={64}
                        maxHeight={240}
                        value={text}
                        onChange={(next) => setConfig(k, next)}
                      />
                    </Field>
                  );
                }
                return (
                  <Field k={fieldLabel(k, d)} hint={d?.description} key={k}>
                    <input
                      // `type="text"` even for a number. A number input reports an
                      // empty string for every invalid keystroke, so the refusal
                      // below could never name what was actually typed.
                      aria-label={'config ' + k}
                      className={INPUT}
                      placeholder={original === null ? 'not set' : undefined}
                      value={text}
                      onChange={(e) => setConfig(k, e.target.value)}
                    />
                  </Field>
                );
              })}
              {found?.config && (
                <p className="rounded-lg border border-err/30 bg-err/10 p-2.5 text-mini leading-relaxed text-err">
                  {found.config}
                </p>
              )}
            </div>
          ) : (
            <dl>
              {scalarKeys.map((k) => {
                const val = (node.config ?? {})[k];
                const d = descriptorOf(node, k);
                return (
                  <Row
                    key={k}
                    k={fieldLabel(k, d)}
                    v={<>
                      {val === null
                        ? <span className="text-fg-muted">not set</span>
                        : <span className="font-mono">{String(val)}</span>}
                      {d?.description && <span className="mt-0.5 block text-micro leading-snug text-fg-muted">{d.description}</span>}
                    </>}
                  />
                );
              })}
            </dl>
          )}

          {/* AN OBJECT OR AN ARRAY IS NOT OFFERED, and the reason is said rather
              than the control greyed out. Editing one means adding or removing a
              key, and a key is what `bodies.ts` reads as `ctx.config.<key>` -- a
              rename parses, stays reachable, leaves `uses` untouched, and fails
              at 04:00. */}
          {nestedKeys.length > 0 && (
            <p className={`mt-2 ${NOTE}`}>
              <Lock className="mt-px h-3.5 w-3.5 shrink-0" />
              <span>
                <span className="font-mono">{nestedKeys.join(', ')}</span>{' '}
                {nestedKeys.length === 1 ? 'holds' : 'hold'} a nested value, edited in{' '}
                <span className="font-mono">graph.json</span> itself. This panel changes what a
                setting IS, never which settings exist -- a body reads them by name.
              </span>
            </p>
          )}
        </Section>
      )}

      {agent && (
        <Section title="Agent session">
          {editing ? (
            <div className="space-y-2">
              <Field k="harness">
                <select
                  aria-label="harness"
                  className={INPUT}
                  value={v.harness}
                  onChange={(e) => set({ harness: e.target.value })}
                >
                  {/* Absence is a real state -- `readAgentStep` refuses a step
                      that names no harness -- so it is offered as itself rather
                      than silently resolved to the first option. */}
                  {v.harness === '' && <option value="">-- name a harness --</option>}
                  {v.harness !== '' && !harnesses?.some((h) => h.harness === v.harness) && (
                    <option value={v.harness}>{v.harness} (not installed here)</option>
                  )}
                  {harnesses?.map((h) => <option key={h.harness} value={h.harness}>{h.harness}</option>)}
                </select>
              </Field>

              {/* NO `defaultSpec`. A null model resolves to whatever the HARNESS
                  defaults to, which the Settings default does not name -- so
                  naming one here would be a claim about the run that is false. */}
              <Field k="model">
                <ModelPicker
                  value={v.model}
                  onChange={(spec) => set({ model: spec })}
                  models={models}
                  placeholder="Use global default"
                  compact
                  fullWidth
                />
              </Field>

              <Field k="access">
                {/*
                  THE SERVER'S OWN WORDING, VERBATIM, AND FOR EVERY TIER -- not
                  only the chosen one. `core/agent-access.js` owns this prose
                  because read-only means whatever the HARNESS means by it, so
                  the description has to name the mechanism and say whose
                  guarantee it is. Choosing a tier without reading it is exactly
                  the mistake worth preventing.
                */}
                {tiers === undefined ? (
                  <p className="text-mini leading-relaxed text-fg-muted">
                    No tiers known for <span className="font-mono">{v.harness || 'this step'}</span>.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {tiers.map((t) => (
                      <label
                        key={t.access}
                        className={`flex cursor-pointer items-start gap-2 rounded-lg border p-2 text-mini leading-relaxed ${
                          v.access === t.access
                            ? 'border-line-strong bg-surface-2 text-fg'
                            : 'border-line bg-[var(--surface-wash)] text-fg-2'
                        }`}
                      >
                        <input
                          type="radio"
                          name={`access-${node.id}`}
                          className="mt-0.5 shrink-0"
                          value={t.access}
                          checked={v.access === t.access}
                          onChange={() => set({ access: t.access })}
                        />
                        <span>
                          <span className="block font-mono text-fg">{t.access}</span>
                          {t.description}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </Field>

              <Field k="cwd">
                <input
                  aria-label="working directory"
                  className={INPUT}
                  placeholder="the task's own run directory"
                  value={v.cwd}
                  onChange={(e) => set({ cwd: e.target.value })}
                />
              </Field>

              <Field k="prompt">
                {catalog ? (
                  <AgentPromptField
                    doc={doc}
                    node={node}
                    catalog={catalog}
                    run={run}
                    value={v.prompt}
                    onChange={(next) => set({ prompt: next })}
                  />
                ) : (
                  <AutoGrowTextarea
                    aria-label="prompt"
                    className={`${INPUT} leading-relaxed`}
                    minHeight={96}
                    maxHeight={320}
                    value={v.prompt}
                    onChange={(next) => set({ prompt: next })}
                  />
                )}
              </Field>

              {found?.agent && (
                <p className="rounded-lg border border-err/30 bg-err/10 p-2.5 text-mini leading-relaxed text-err">
                  {found.agent}
                </p>
              )}
            </div>
          ) : (
            <>
              <dl>
                <Row k="harness" v={v.harness ? <span className="font-mono">{v.harness}</span> : NONE} />
                <Row k="model" v={v.model ? <span className="font-mono">{v.model}</span>
                  : <span className="text-fg-muted">the harness default</span>} />
                <Row k="access" v={<span className="font-mono">{v.access || '-'}</span>} />
                <Row k="cwd" v={v.cwd ? <span className="font-mono text-mini">{v.cwd}</span>
                  : <span className="text-fg-muted">the task&apos;s own run directory</span>} />
              </dl>

              {/*
                THE SERVER'S OWN WORDING, VERBATIM. A shorter label written here
                would be a promise this host cannot keep.
              */}
              {tier && (
                <p className={`mt-2 flex items-start gap-2 rounded-lg border p-2.5 text-mini leading-relaxed ${
                  v.access === 'full'
                    ? 'border-warn/30 bg-warn/10 text-warn'
                    : 'border-line bg-[var(--surface-wash)] text-fg-2'
                }`}>
                  <Bot className="mt-px h-3.5 w-3.5 shrink-0" />{tier.description}
                </p>
              )}
            </>
          )}
        </Section>
      )}

      <Section title="Body">
        <p className={NOTE}>
          {hasBody === true ? <Code2 className="mt-px h-3.5 w-3.5 shrink-0" /> : <FileJson className="mt-px h-3.5 w-3.5 shrink-0" />}
          {/* ONE span: `NOTE` is a flex row, so bare text and a nested span
              became separate columns. Invisible until a body was ever found. */}
          <span>{hasBody === 'loading' && !isAgentStep(node)
            ? <>Reading bodies.ts...</>
            : hasBody === true
            ? <>Its body is TypeScript in <span className="font-mono">bodies.ts</span>, editable from the node view&apos;s Code tab -- a save is typechecked and loaded before it is written.</>
            : agent
              ? editing
                ? <>No code: it is configured entirely on the graph, which is why its model, harness and tier are editable here.</>
                : <>No code: it is configured entirely on the graph rather than in a body.</>
              : bodyProblem
                // UNKNOWN IS NOT NONE. The outline could not list every body, so
                // saying this node has none would be a guess stated as a fact.
                ? <>Could not tell from source whether it has a body: {bodyProblem}</>
                : <>No body of its own. A {node.kind} carries no work.</>}</span>
        </p>
      </Section>

      {!doc.editable && (
        <p className={`mt-auto ${NOTE}`}>
          <Lock className="mt-px h-3.5 w-3.5 shrink-0" />
          {doc.form === 'module'
            ? <>This automation is a single TypeScript module, so its wiring is code and the canvas can only show it. Convert it to <span className="font-mono">graph.json</span> + <span className="font-mono">bodies.ts</span> to edit it here.</>
            : <>A workflow&apos;s graph is derived from <span className="font-mono">workflow.json</span>, so it is shown here and changed in the{' '}
                <WorkflowEditorLink name={doc.name}>workflow editor</WorkflowEditorLink>.</>}
        </p>
      )}
    </div>
  );
}

function DocumentPanel({ doc, unsavedDraft }: { doc: FlowDocument; unsavedDraft?: boolean }) {
  const isWorkflow = doc.form === 'workflow';
  return (
    <div className={PANEL}>
      {/* A WORKFLOW IS NOT AN AUTOMATION, AND THIS PANEL USED TO CALL IT ONE.
          The two words name different things to the owner -- a workflow is a
          multi-phase project run, an automation fires on an event -- and one
          heading for both is the confusion this page exists to remove. */}
      <Section title={isWorkflow ? 'Workflow' : 'Automation'}>
        <dl>
          <Row k="name" v={doc.name} />
          <Row k="label" v={doc.label} />
          <Row k="form" v={<span className="font-mono">{doc.form}</span>} />
          <Row k="nodes" v={doc.graph.nodes.length} />
          <Row k="edges" v={doc.graph.edges.length} />
          {/* `break-all`, not `break-words`: a Windows path has no spaces and
              no hyphens to break at, so it overflowed its column. */}
          <Row k="file" v={<span className="block break-all font-mono text-mini leading-snug">{doc.file}</span>} title={doc.file} />
        </dl>
      </Section>

      {/*
        The EFFECTIVE `uses` (declared + derived from the typed nodes) IS A
        CONTRACT THE RUNTIME KEEPS, not a description. The host refuses any
        outward action not on this list, live and in preview alike, fail-closed
        -- so an EMPTY list is a real and strong statement, and it is rendered
        as one rather than as blank space. The file's own `uses` is NOT this
        list: it is empty for a typed-only automation.
      */}
      <Section title="May do outside this app">
        {unsavedDraft && (
          <p className={NOTE}>
            <Info className="mt-px h-3.5 w-3.5 shrink-0" />
            This list reflects the saved file. Unsaved canvas changes are not counted until you save.
          </p>
        )}
        {/* NULL IS NOT EMPTY. `[]` is a real and strong claim the host
            enforces; null means the question does not apply -- a workflow's
            branches drive Ralph loops and nothing here bounds them. Showing
            the second as the first would put a safety on screen that the
            runtime does not provide. */}
        {doc.effectiveUses === null ? (
          <p className="rounded-lg border border-warn/30 bg-warn/10 p-2.5 text-mini leading-relaxed text-warn">
            Not bounded. A workflow&apos;s branches run Ralph loops, which do whatever the agent
            inside them does -- there is no declaration for this host to enforce.
          </p>
        ) : doc.effectiveUses.length === 0 ? (
          <p className={NOTE}>
            Nothing. Neither its declaration nor its nodes name an outward action, and the host refuses anything else.
          </p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {doc.effectiveUses.map((u) => (
              <li key={u} className="rounded-[6px] border border-line bg-[var(--surface-wash)] px-2 py-0.5 font-mono text-mini text-fg-2">
                {u}
              </li>
            ))}
          </ul>
        )}
      </Section>

      {/* THE ONE THING THIS PAGE CANNOT DO, AND WHERE TO GO AND DO IT. The
          canvas is read-only for a workflow, so running it, editing its brief,
          steering it or adding a phase all live on `/workflows`. That page is
          no longer in the sidebar, which makes this the way there. */}
      {isWorkflow && (
        <Section title="Change it">
          <p className={NOTE}>
            <SquarePen className="mt-px h-3.5 w-3.5 shrink-0" />
            <span>
              This canvas shows a workflow and does not change one. Its phases, branches, gates,
              brief and steering -- and the controls that start and stop a run -- are in the{' '}
              <WorkflowEditorLink name={doc.name}>workflow editor</WorkflowEditorLink>.
            </span>
          </p>
        </Section>
      )}

      <p className={`mt-auto ${NOTE}`}>
        <Info className="mt-px h-3.5 w-3.5 shrink-0" />
        Select a node to see what it is and what it may do.
      </p>
    </div>
  );
}
