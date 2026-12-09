/**
 * `google` -- run one `google-all` command. Action `google:<command>`.
 *
 * WRITE commands are AT-MOST-ONCE. The key is a hash of the trigger's identity
 * for this node (`ctx.key`), the command, the resolved arguments and the resolved
 * attachments, kept in a per-node ledger in state (`once.<nodeId>`, newest 500).
 * A repeat -- the same event re-run, a retry after a later node failed -- returns
 * the stored result without calling google. Reads are never ledgered.
 *
 * The result is recorded AFTER the call succeeds, so a call that throws can be
 * retried. The price is a window: a process that dies between google's reply and
 * the ledger write repeats the write on the next run. A record-first ledger would
 * close that window by turning every failed call into a permanent skip, which is
 * the worse trade for a draft or a calendar entry.
 *
 * The action is exactly `google:<command>`, so `gmail-draft` never implies
 * `gmail-send` (the priority-inbox rule: a write template's destructive twin
 * stays out of `uses`). A write also derives `state`, because the ledger lives
 * there.
 */

import { createHash } from 'node:crypto';

import { folderPath, isDataRootPath, relativePathProblem } from '../paths.ts';
import { isRecord, scopeWith, type NodeEnv, type NodeType } from '../node-type.ts';
import { readSlot, withSlot } from '../state-slot.ts';
import { resolveTemplate, resolveValue } from '../template.ts';

/**
 * Commands that change something outside the app. `test/automation-google-nodes.test.js`
 * compares this list with google-all's own parser list and the preview's read
 * allowlist, so a command added to the CLI cannot silently sit outside both.
 */
export const GOOGLE_WRITE_COMMANDS: readonly string[] = [
  'gmail-draft', 'gmail-send',
  'calendar-create', 'calendar-update', 'calendar-delete',
  'drive-share',
  'docs-create', 'docs-insert', 'docs-append', 'docs-replace',
  'sheets-write', 'sheets-create', 'sheets-clear', 'sheets-append',
  'tasks-create', 'tasks-complete', 'tasks-update', 'tasks-delete',
  'youtube-playlist-item-remove',
];

/**
 * `batch` reads JSON commands from stdin, so one node would hide any number of
 * calls from the ledger and from `uses`; `authorize` opens an OAuth flow that
 * needs a person. Neither is a node.
 */
export const GOOGLE_NOT_A_NODE: readonly string[] = ['batch', 'authorize'];

export const LEDGER_CAP = 500;
const COMMAND = /^[a-z][a-z0-9-]*$/;
const FLAG = /^[a-z][a-z0-9-]*$/;

const isWrite = (command: string): boolean => GOOGLE_WRITE_COMMANDS.includes(command);

/** Resolved `args` -> argv. `true` is a bare flag, `false` omits, an array repeats, the rest stringify. */
export function argvOf(args: Record<string, unknown>): string[] {
  const argv: string[] = [];
  for (const [name, value] of Object.entries(args)) {
    const flag = `--${name}`;
    if (value === true) argv.push(flag);
    else if (value === false) continue;
    else if (Array.isArray(value)) {
      for (const one of value) argv.push(flag, valueText(one, name));
    } else argv.push(flag, valueText(value, name));
  }
  return argv;
}

function valueText(value: unknown, flag: string): string {
  if (value === null || value === undefined) throw new Error(`argument "${flag}" resolved to ${value === null ? 'null' : 'nothing'}; give it a value or leave it out`);
  if (typeof value === 'boolean') throw new Error(`argument "${flag}" has a true/false inside a list; only a whole argument can be a bare flag`);
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return JSON.stringify(value);
}

/**
 * The commands that WRITE A LOCAL FILE, and the flags naming where. google-all runs with its own
 * skill folder as the working directory, so a bare or `{{ run.folder }}` value would land inside
 * the skill. These flags are resolved exactly like an attachment: inside this automation or its
 * run folder, made absolute by the host, and refused when absolute, climbing out, or a data-root
 * ("/x") path. In a preview the run folder is the preview's own record folder, so a preview
 * download cannot land anywhere else.
 */
export const LOCAL_PATH_FLAGS: Readonly<Record<string, readonly string[]>> = {
  'drive-download': ['output-dir', 'output-path'],
  'gmail-download-attachment': ['output-dir'],
};

const sha1 = (text: string): string => createHash('sha1').update(text).digest('hex');

const literalOk = (v: unknown): boolean => ['string', 'number', 'boolean'].includes(typeof v);

interface LedgerEntry { readonly key: string; readonly result: unknown }

export const googleNode: NodeType = {
  type: 'google',
  kinds: ['step'],
  group: 'act',
  label: 'Google',
  description: 'Run one Google Workspace command (Gmail, Calendar, Drive, Docs, Sheets, Tasks, YouTube). Commands that write happen at most once per trigger.',
  settings: {
    command: {
      kind: 'text',
      required: true,
      label: 'Command',
      description: 'The google-all command, e.g. gmail-search or calendar-create.',
    },
    args: {
      kind: 'fields',
      required: false,
      label: 'Arguments',
      description: 'Flag -> value. true is a bare flag, false leaves it out, a list repeats the flag. Values may use {{ references }}.',
    },
    attach: {
      kind: 'template',
      required: false,
      label: 'Attachments',
      description: 'A file path, or a list of them, inside this automation or its run folder (e.g. {{ run.folder }}/report.pdf).',
    },
  },
  starter: () => ({ kind: 'step', config: { command: 'gmail-search' } }),
  summary: (node) => `google ${String(node.config?.['command'])}`,
  validate(node) {
    const problems: string[] = [];
    const at = `node "${node.id}" (type google)`;
    const command = node.config?.['command'];
    if (typeof command === 'string') {
      if (!COMMAND.test(command)) problems.push(`${at} setting "command" ${JSON.stringify(command)} must look like gmail-search (lower case letters, digits and "-")`);
      else if (GOOGLE_NOT_A_NODE.includes(command)) problems.push(`${at} setting "command" ${JSON.stringify(command)} is not available as a node`);
    }
    const args = node.config?.['args'];
    if (isRecord(args)) {
      for (const [name, value] of Object.entries(args)) {
        if (!FLAG.test(name)) problems.push(`${at} argument "${name}" is not a flag name (lower case letters, digits and "-")`);
        const ok = literalOk(value) || (Array.isArray(value) && value.every((v) => typeof v === 'string' || typeof v === 'number'));
        if (!ok) problems.push(`${at} argument "${name}" must be text, a number, true/false or a list of text/numbers`);
      }
    }
    for (const flag of typeof command === 'string' ? (LOCAL_PATH_FLAGS[command] ?? []) : []) {
      const value = isRecord(args) ? args[flag] : undefined;
      // A literal is fully known now; a templated one is checked when it resolves.
      if (typeof value !== 'string' || value.includes('{{')) continue;
      const problem = isDataRootPath(value)
        ? 'starts with "/", a data-root path, which is read-only and never a download destination'
        : relativePathProblem(value);
      if (problem !== null) problems.push(`${at} argument "${flag}" ${JSON.stringify(value)} ${problem}`);
    }
    return problems;
  },
  actions(node) {
    const command = node.config?.['command'] as string;
    return isWrite(command) ? [`google:${command}`, 'state'] : [`google:${command}`];
  },
  build(node, _graph, env) {
    const command = node.config?.['command'] as string;
    const argSpec = node.config?.['args'] ?? {};
    const attachSpec = node.config?.['attach'] as string | undefined;
    const write = isWrite(command);
    const what = `google "${node.id}" (${command})`;

    return async (ctx) => {
      const scope = await scopeWith(ctx, env, argSpec, attachSpec);
      const args = resolveValue(argSpec, scope) as Record<string, unknown>;
      for (const flag of LOCAL_PATH_FLAGS[command] ?? []) {
        if (Object.hasOwn(args, flag)) args[flag] = env.resolveDataPath(folderPath(env, args[flag], `${what} argument "${flag}"`));
      }
      const attachPaths = attachSpec === undefined ? [] : attachList(resolveTemplate(attachSpec, scope), env, what);

      const argv = argvOf(args);
      // The account the task runs as is the default, so a node need not repeat it;
      // an explicit `account` argument wins.
      if (env.caps.account !== null && !Object.hasOwn(args, 'account')) argv.unshift('--account', env.caps.account);
      for (const p of attachPaths) argv.push('--attach', env.resolveDataPath(p));

      if (!write) return env.caps.google(command, argv);

      const key = sha1(JSON.stringify([ctx.key(node.id), command, args, attachPaths]));
      const seen = readSlot(await env.updateState(() => undefined), 'once', node.id) as LedgerEntry[];
      const prior = seen.find((e) => e.key === key);
      if (prior) return prior.result;

      const result = await env.caps.google(command, argv);
      try {
        await env.updateState((s) => withSlot(s, 'once', node.id, [...readSlot(s, 'once', node.id), { key, result }], LEDGER_CAP));
      } catch (err) {
        throw new Error(`${what} SUCCEEDED but recording it in the once-ledger failed, so a retry may repeat it: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
      }
      return result;
    };
  },
};

function attachList(resolved: unknown, env: NodeEnv, what: string): string[] {
  const list = Array.isArray(resolved) ? resolved : [resolved];
  return list.map((p) => folderPath(env, p, `${what} attachment`));
}
