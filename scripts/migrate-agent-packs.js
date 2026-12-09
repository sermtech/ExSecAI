/**
 * migrate-agent-packs -- the one-time cutover from flat AGENTS/<name>.md roles to agent
 * pack folders (plan step 6d, docs/plans/2026-11-17-agents-step6-spec.md).
 *
 * 1. Every task (the files `core/task-scanner.js#scanTasks` treats as tasks) and every
 *    saved prompt (TASKS/PROMPTS/*.md) whose FIRST `Agent:` line (what parseTaskField reads)
 *    names an old role gets it rewritten by the MAP below. Only that line changes; line endings kept.
 * 2. A file whose first `Agent:` line is a template placeholder like `[appropriate-agent-role]`
 *    gets a header `Agent: secretary` inserted after its leading Key: value block.
 * 3. Every flat file in AGENTS/ (old roles, README.md, *.bak-*) moves to AGENTS/_archive/.
 * 4. Every pack is checked; the run reports "CHECK <n> packs, <m> with errors".
 *
 * Dry run by default (prints every change, writes nothing). `--execute` refuses while the
 * dashboard answers on 127.0.0.1:<port> (stop it first), on any UNMAPPED name, and when a
 * MAP target is not a pack. Usage errors: stderr, exit 2.
 */
import fs from 'fs';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import { exitOnHelp } from './core/cli-help.js';
import { resolveDataRoot } from './core/data-root.js';
import { atomicWrite, readAdvancedSettings } from './core/file-ops.js';
import { scanTasks } from './core/task-scanner.js';
import { listPacks, checkPack, isPackFolder } from './core/agent-pack.js';

const USAGE = `usage: node scripts/migrate-agent-packs.js [--data-root=<dir>] [--execute] [--port=<n>]
  Cut over from flat AGENTS/<name>.md roles to agent packs: rewrite task/prompt Agent: lines,
  archive flat files to AGENTS/_archive/, check every pack. Dry run unless --execute.
  --execute refuses while the dashboard answers on 127.0.0.1:<port> (default 3001).
  Exit 0: done (or dry run clean). Exit 1: refused or unmapped names. Exit 2: usage mistake.`;

/** Old role name -> pack slug. Decisions: interviews/agents-fail-fast.md and step-6 spec. */
export const MAP = {
  'admin-assistant': 'secretary',
  'Admin Assistant': 'secretary',
  'email-specialist': 'secretary',
  'research-analyst': 'researcher',
  'creative-director': 'designer',
  'content-publisher': 'designer',
};
const BODY_ONLY_DEFAULT = 'secretary';

const args = process.argv.slice(2);
exitOnHelp(USAGE, args);
const known = (a) => a === '--execute' || a.startsWith('--data-root=') || /^--port=\d+$/.test(a);
if (args.some((a) => !known(a))) {
  process.stderr.write(`${USAGE}\n`);
  process.exit(2);
}
const execute = args.includes('--execute');
const port = Number((args.find((a) => a.startsWith('--port=')) || '--port=3001').slice(7));

const codeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let dataRoot;
try {
  dataRoot = resolveDataRoot({ codeRoot });
} catch (e) {
  process.stderr.write(`${/** @type {Error} */ (e).message}\n${USAGE}\n`);
  process.exit(2);
}
const tasksDir = path.join(dataRoot, 'TASKS');
const agentsDir = path.join(dataRoot, 'AGENTS');
const rel = (p) => path.relative(dataRoot, p);
const out = (line) => process.stdout.write(`${line}\n`);

/** The header is the leading `Key: value` block, up to the first blank or `#` line. */
function headerEnd(lines) {
  const i = lines.findIndex((l) => l.trim() === '' || l.startsWith('#'));
  return i === -1 ? lines.length : i;
}

function plan() {
  const packs = new Set(fs.readdirSync(agentsDir, { withFileTypes: true }).filter(isPackFolder).map((d) => d.name));
  const files = new Set(scanTasks(tasksDir, path.join(dataRoot, 'CONFIG')).map((t) => t.filePath));
  const promptsDir = path.join(tasksDir, 'PROMPTS');
  if (fs.existsSync(promptsDir)) {
    for (const f of fs.readdirSync(promptsDir)) if (f.endsWith('.md')) files.add(path.join(promptsDir, f));
  }
  const edits = [];
  const unmapped = [];
  for (const file of [...files].sort()) {
    const text = fs.readFileSync(file, 'utf8');
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);
    // The FIRST `Agent:` line anywhere is what core/parse-task.js#parseTaskField reads.
    const at = lines.findIndex((l) => /^Agent:/i.test(l));
    if (at === -1) continue;
    const value = lines[at].replace(/^Agent:[ \t]*/i, '').trim();
    if (!value || packs.has(value)) continue;
    if (/^\[.*\]$/.test(value)) {
      // A template placeholder in a body is being read as the agent: give the file a
      // real header line above it, and leave the body text alone.
      const end = headerEnd(lines);
      const next = [...lines.slice(0, end), `Agent: ${BODY_ONLY_DEFAULT}`, ...lines.slice(end)];
      edits.push({ file, line: `INSERT  ${rel(file)}  Agent: ${BODY_ONLY_DEFAULT} (the first Agent: line was the placeholder ${value})`, text: next.join(eol) });
      continue;
    }
    const to = MAP[value];
    if (!to) {
      unmapped.push(`UNMAPPED  ${rel(file)}  Agent: ${value}`);
      continue;
    }
    const next = [...lines];
    next[at] = `Agent: ${to}`;
    edits.push({ file, line: `TASK  ${rel(file)}  Agent: ${value} -> ${to}`, text: next.join(eol) });
  }
  const moves = fs.readdirSync(agentsDir, { withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => ({ from: path.join(agentsDir, d.name), to: path.join(agentsDir, '_archive', d.name) }));
  const missingTargets = [...new Set(Object.values(MAP))].filter((s) => !packs.has(s));
  return { edits, unmapped, moves, missingTargets };
}

function portAnswers(p) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port: p });
    const done = (v) => { sock.destroy(); resolve(v); };
    sock.setTimeout(1000, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

if (!fs.existsSync(agentsDir)) {
  out(`no AGENTS folder at ${agentsDir}`);
  process.exit(1);
}
const { edits, unmapped, moves, missingTargets } = plan();
for (const e of edits) out(e.line);
for (const m of moves) out(`ARCHIVE  ${rel(m.from)} -> ${rel(m.to)}`);
for (const u of unmapped) out(u);
for (const s of missingTargets) out(`REFUSE  mapping target "${s}" is not a pack in ${rel(agentsDir)}`);
const collisions = moves.filter((m) => fs.existsSync(m.to));
for (const c of collisions) out(`REFUSE  ${rel(c.to)} already exists`);

if (!execute) {
  out(`DRY RUN: ${edits.length} file edits, ${moves.length} archive moves, ${unmapped.length} unmapped. Nothing written.`);
  process.exit(unmapped.length || missingTargets.length || collisions.length ? 1 : 0);
}
if (unmapped.length || missingTargets.length || collisions.length) {
  out('REFUSED: fix the lines above (map every name to a pack), then run again. Nothing written.');
  process.exit(1);
}
if (await portAnswers(port)) {
  out(`REFUSED: the dashboard is running on 127.0.0.1:${port}. Stop it (by PID), then run again. Nothing written.`);
  process.exit(1);
}

for (const e of edits) atomicWrite(e.file, e.text);
if (moves.length) fs.mkdirSync(path.join(agentsDir, '_archive'), { recursive: true });
for (const m of moves) fs.renameSync(m.from, m.to);

const limits = { availableSkills: null, maxBodyChars: readAdvancedSettings(dataRoot).agent_role_max_chars };
const slugs = await listPacks(agentsDir);
let broken = 0;
for (const slug of slugs) {
  const errs = (await checkPack(agentsDir, slug, limits)).filter((f) => f.level === 'error');
  if (errs.length) broken += 1;
  for (const f of errs) out(`ERROR  ${slug}  ${f.where}: ${f.message}`);
}
out(`CHECK  ${slugs.length} packs, ${broken} with errors`);
out(`DONE: ${edits.length} file edits, ${moves.length} archive moves.`);
process.exit(broken ? 1 : 0);
