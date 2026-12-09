/**
 * Leaves the terminal host a record of which agent session runs in its terminal, and
 * installs/removes the hook files that call it (plan: docs/plans/2026-11-13-terminal-auto-resume-plan.md,
 * Part C). As a hook (`agent-session-hook.js claude|codex`, SessionStart JSON on stdin) it
 * writes `<EXSECAI_TERMINAL_DIR>/agent-session.json` and prints NOTHING on stdout: Claude
 * puts SessionStart stdout into the model's context. Node builtins only, so it starts fast.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { exitOnHelp } from '../../core/cli-help.js';
import { writeAgentSession } from './agent-session.js';

const USAGE = [
  'usage: node scripts/dashboard/terminal-host/agent-session-hook.js <claude|codex>      (hook; SessionStart JSON on stdin)',
  '       node scripts/dashboard/terminal-host/agent-session-hook.js --install [--home <dir>] [--dry-run]',
  '       node scripts/dashboard/terminal-host/agent-session-hook.js --uninstall [--home <dir>]',
  '',
  'As a hook: writes <EXSECAI_TERMINAL_DIR>/agent-session.json; does nothing when that variable is unset.',
  'Install adds one SessionStart hook to <home>/.claude/settings.json and <home>/.codex/hooks.json, an',
  'OpenCode plugin and a Pi extension, beside any existing entries. --home defaults to the user home.',
].join('\n');

exitOnHelp(USAGE);

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(here, 'agent-session-hook.js').replaceAll('\\', '/');
const WRITER_URL = pathToFileURL(path.join(here, 'agent-session.js')).href;
const PLUGIN_NAME = 'exsecai-agent-session';
const HOOK_AGENTS = ['claude', 'codex'];

function usageError(message) {
  process.stderr.write(`${message}\n${USAGE}\n`);
  process.exit(2);
}

function parseArgs(args) {
  const opts = { agent: null, install: false, uninstall: false, dryRun: false, home: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--install') opts.install = true;
    else if (a === '--uninstall') opts.uninstall = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--home') {
      const v = args[++i];
      if (!v || v.startsWith('--')) usageError('--home needs a directory');
      opts.home = v;
    } else if (a.startsWith('-')) usageError(`unknown option ${a}`);
    else if (opts.agent === null) opts.agent = a;
    else usageError(`unexpected argument ${a}`);
  }
  const modes = [opts.agent !== null, opts.install, opts.uninstall].filter(Boolean).length;
  if (modes !== 1) usageError('give exactly one of <claude|codex>, --install, --uninstall');
  if (opts.agent !== null && !HOOK_AGENTS.includes(opts.agent)) usageError(`unknown agent ${opts.agent}`);
  if (opts.agent !== null && (opts.home || opts.dryRun)) usageError('--home and --dry-run belong to --install/--uninstall');
  if (opts.dryRun && !opts.install) usageError('--dry-run belongs to --install');
  return opts;
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

async function runHook(agent) {
  const text = await readStdin(); // drain even when idle, so the agent never sees a closed pipe
  const dir = process.env.EXSECAI_TERMINAL_DIR;
  if (!dir) return;
  let payload;
  try {
    payload = JSON.parse(text);
  } catch (err) {
    throw new Error(`hook payload is not JSON: ${err.message}`);
  }
  if (payload === null || typeof payload !== 'object') throw new Error('hook payload is not an object');
  const stat = await fs.stat(dir).catch((err) => {
    if (err.code === 'ENOENT') throw new Error(`EXSECAI_TERMINAL_DIR does not exist: ${dir}`);
    throw err;
  });
  if (!stat.isDirectory()) throw new Error(`EXSECAI_TERMINAL_DIR is not a directory: ${dir}`);
  await writeAgentSession(dir, {
    agent,
    sessionId: payload.session_id,
    cwd: payload.cwd,
    source: payload.source,
  });
}

// ---- install / uninstall ----

const commandFor = (agent) => `node "${SCRIPT}" ${agent}`;
const hookEntry = (agent) => ({ type: 'command', command: commandFor(agent), timeout: 10 });

async function readText(file) {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function jsonIndent(text) {
  const m = /^\n?([ \t]+)"/m.exec(text || '');
  return m ? m[1] : 2;
}

async function writeText(file, text, opts) {
  if (opts.dryRun) return;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
}

const isOurs = (hook, agent) => Boolean(hook) && hook.command === commandFor(agent);

/** Add (install) or remove (uninstall) our SessionStart group in a hooks JSON file. */
async function editHooksJson(file, agent, opts, install) {
  const text = await readText(file);
  const doc = text === null || text.trim() === '' ? {} : JSON.parse(text);
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) throw new Error(`${file}: top level is not an object`);
  const groups = doc.hooks && doc.hooks.SessionStart;
  if (groups !== undefined && !Array.isArray(groups)) throw new Error(`${file}: hooks.SessionStart is not an array`);
  const present = (groups || []).some((g) => Array.isArray(g.hooks) && g.hooks.some((h) => isOurs(h, agent)));
  if (install) {
    if (present) return console.log(`= ${file}: SessionStart hook already present`);
    const group = { hooks: [hookEntry(agent)] };
    doc.hooks = doc.hooks || {};
    doc.hooks.SessionStart = [...(groups || []), group];
    console.log(`${opts.dryRun ? '(dry run) ' : ''}+ ${file}\n    hooks.SessionStart[${doc.hooks.SessionStart.length - 1}] = ${JSON.stringify(group)}`);
  } else {
    if (!present) return console.log(`= ${file}: no SessionStart hook of ours`);
    const kept = [];
    for (const g of groups) {
      const rest = Array.isArray(g.hooks) ? g.hooks.filter((h) => !isOurs(h, agent)) : g.hooks;
      if (Array.isArray(g.hooks) && rest.length === 0) continue;
      kept.push(rest === g.hooks ? g : { ...g, hooks: rest });
    }
    if (kept.length) doc.hooks.SessionStart = kept;
    else delete doc.hooks.SessionStart;
    if (Object.keys(doc.hooks).length === 0) delete doc.hooks;
    console.log(`- ${file}: removed our SessionStart hook`);
  }
  await writeText(file, `${JSON.stringify(doc, null, jsonIndent(text))}\n`, opts);
}

async function renderTemplate(name) {
  const tmpl = await fs.readFile(path.join(here, 'agent-hooks', name), 'utf8');
  return tmpl.replace('__AGENT_SESSION_URL__', JSON.stringify(WRITER_URL));
}

async function editFile(file, template, opts, install) {
  const existing = await readText(file);
  if (install) {
    const content = await renderTemplate(template);
    if (existing === content) return console.log(`= ${file}: already installed`);
    console.log(`${opts.dryRun ? '(dry run) ' : ''}${existing === null ? '+' : '~'} ${file} (from agent-hooks/${template})`);
    await writeText(file, content, opts);
  } else {
    if (existing === null) return console.log(`= ${file}: not installed`);
    console.log(`- ${file}`);
    await fs.rm(file);
  }
}

async function runInstall(opts, install) {
  const home = path.resolve(opts.home || os.homedir());
  await editHooksJson(path.join(home, '.claude', 'settings.json'), 'claude', opts, install);
  await editHooksJson(path.join(home, '.codex', 'hooks.json'), 'codex', opts, install);
  await editFile(path.join(home, '.config', 'opencode', 'plugins', `${PLUGIN_NAME}.js`), 'opencode-plugin.js.tmpl', opts, install);
  await editFile(path.join(home, '.pi', 'agent', 'extensions', `${PLUGIN_NAME}.ts`), 'pi-extension.ts.tmpl', opts, install);
  if (install) {
    console.log('Note: Codex runs a new hook only after you trust it (Codex hook review). The trust hash lives in');
    console.log('config.toml and Codex computes it, so this script cannot set it: review the hook once in Codex.');
  }
}

const opts = parseArgs(process.argv.slice(2));
try {
  if (opts.agent) await runHook(opts.agent);
  else await runInstall(opts, opts.install);
} catch (err) {
  process.stderr.write(`agent-session-hook: ${err.message}\n`);
  process.exit(1);
}
