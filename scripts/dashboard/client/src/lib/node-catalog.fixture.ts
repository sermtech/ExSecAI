/**
 * A `NodeCatalog` shaped like `scripts/automation/schema/node-catalog.json`
 * (spec A1), for tests only -- the server half is built separately, so the
 * client is coded against the contract and this is its stand-in.
 *
 * The types mirror the real registry's settings (`nodes/types/*.ts`) closely
 * enough to exercise every setting kind; `probe` is synthetic and exists only so
 * one type carries a setting of EVERY kind.
 */
import type { CatalogType, NodeCatalog } from './types';

const type = (t: Partial<CatalogType> & Pick<CatalogType, 'type' | 'kinds' | 'group' | 'label' | 'settings' | 'starter'>): CatalogType => ({
  description: `${t.label} description`,
  itemSettings: [],
  outputs: { mode: 'none' },
  ...t,
});

export const GOOGLE: CatalogType = type({
  type: 'google', kinds: ['step'], group: 'read', label: 'Google',
  settings: {
    command: { kind: 'text', required: true, label: 'Command', description: 'A google-all command.' },
    args: { kind: 'fields', required: false, label: 'Arguments', description: 'Flag -> value.' },
    attach: { kind: 'template', required: false, label: 'Attachments', description: 'A file path.' },
  },
  starter: { kind: 'step', config: { command: 'gmail-search' } },
});

export const IF: CatalogType = type({
  type: 'if', kinds: ['branch'], group: 'logic', label: 'If',
  settings: {
    combinator: { kind: 'choice', required: true, label: 'Combine with', description: 'and / or', choices: ['and', 'or'] },
    conditions: { kind: 'conditions', required: true, label: 'Conditions', description: 'Each is left, op, right.' },
  },
  outputs: { mode: 'fixed', fixed: ['true', 'false'] },
  starter: { kind: 'branch', outputs: ['true', 'false'], config: { combinator: 'and', conditions: [{ left: '{{ trigger }}', op: 'exists' }] } },
});

export const FILTER: CatalogType = type({
  type: 'filter', kinds: ['step'], group: 'logic', label: 'Filter',
  settings: {
    list: { kind: 'template', required: true, label: 'List', description: 'The list to filter.' },
    combinator: { kind: 'choice', required: true, label: 'Combine with', description: 'and / or', choices: ['and', 'or'] },
    conditions: { kind: 'conditions', required: true, label: 'Conditions', description: 'Keep items that match.' },
  },
  itemSettings: ['conditions'],
  starter: { kind: 'step', config: { list: '{{ trigger }}', combinator: 'and', conditions: [{ left: '{{ item }}', op: 'exists' }] } },
});

export const FOR_EACH: CatalogType = type({
  type: 'for-each', kinds: ['loop'], group: 'logic', label: 'For each',
  settings: { list: { kind: 'template', required: true, label: 'List', description: 'The list to walk.' } },
  outputs: { mode: 'fixed', fixed: ['done', 'each'] },
  starter: { kind: 'loop', outputs: ['done', 'each'], config: { list: '{{ trigger }}' } },
});

export const WRITE: CatalogType = type({
  type: 'write', kinds: ['step'], group: 'think', label: 'Write with AI',
  settings: {
    prompt: { kind: 'template', required: true, label: 'Prompt', description: 'What to write.' },
    output: { kind: 'choice', required: false, label: 'Output', description: 'text or json', choices: ['text', 'json'] },
    schema: { kind: 'json-schema', required: false, label: 'JSON schema', description: 'Shape of a json answer.' },
    model: { kind: 'text', required: false, label: 'Model', description: 'provider/id' },
  },
  starter: { kind: 'step', config: { prompt: '' } },
});

export const DECIDE: CatalogType = type({
  type: 'decide', kinds: ['branch'], group: 'think', label: 'Decide with AI',
  settings: {
    prompt: { kind: 'template', required: true, label: 'Question', description: 'What to decide.' },
    model: { kind: 'text', required: false, label: 'Model', description: 'provider/id' },
  },
  outputs: { mode: 'choices' },
  starter: { kind: 'branch', config: { prompt: '' } },
});

export const AGENT: CatalogType = type({
  type: 'agent', kinds: ['step'], group: 'think', label: 'Agent step',
  settings: { prompt: { kind: 'template', required: true, label: 'Prompt', description: 'The agent brief.' } },
  starter: { kind: 'step', config: { agent: { access: 'read-only', cwd: null, prompt: '' } } },
});

export const NOTIFY: CatalogType = type({
  type: 'notify', kinds: ['step'], group: 'report', label: 'Notify',
  settings: { text: { kind: 'template', required: true, label: 'Message', description: 'The Telegram text.' } },
  starter: { kind: 'step', config: { text: '{{ trigger }}' } },
});

export const FILE: CatalogType = type({
  type: 'file', kinds: ['step'], group: 'act', label: 'File',
  settings: {
    path: { kind: 'file', required: true, label: 'File', description: 'A file in the automation folder.' },
    mode: { kind: 'choice', required: true, label: 'Mode', description: 'read or write', choices: ['read', 'write'] },
  },
  starter: { kind: 'step', config: { path: 'rules/voice.md', mode: 'read' } },
});

/** Synthetic: one setting of every kind, required and optional. */
export const PROBE: CatalogType = type({
  type: 'probe', kinds: ['step'], group: 'act', label: 'Probe',
  settings: {
    body: { kind: 'template', required: true, label: 'Body', description: 'template' },
    tag: { kind: 'text', required: false, label: 'Tag', description: 'text' },
    retries: { kind: 'number', required: false, label: 'Retries', description: 'number' },
    dry: { kind: 'boolean', required: false, label: 'Dry run', description: 'boolean' },
    mode: { kind: 'choice', required: true, label: 'Mode', description: 'choice', choices: ['fast', 'slow'] },
    rules: { kind: 'file', required: false, label: 'Rules file', description: 'file' },
    values: { kind: 'fields', required: false, label: 'Values', description: 'fields' },
    when: { kind: 'conditions', required: false, label: 'When', description: 'conditions' },
    shape: { kind: 'json-schema', required: false, label: 'Shape', description: 'json-schema' },
  },
  starter: { kind: 'step', config: { body: 'hello', mode: 'fast' } },
});

export const CATALOG: NodeCatalog = {
  types: [GOOGLE, IF, FILTER, FOR_EACH, WRITE, DECIDE, AGENT, NOTIFY, FILE, PROBE],
  conditionOps: [
    { op: 'exists', label: 'exists', operand: 'none' },
    { op: 'equals', label: 'equals', operand: 'value' },
    { op: 'gt', label: 'is greater than', operand: 'number' },
    { op: 'nthWeekdayOfMonth', label: 'is the Nth weekday of its month', operand: 'numbers' },
    { op: 'isToday', label: 'is today', operand: 'none' },
  ],
  referenceRoots: ['trigger', 'item', 'previous', 'today', 'tomorrow', 'now', 'run', 'automation', 'file'],
  filters: ['json', 'join', 'date', 'lines', 'first'],
};
