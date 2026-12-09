// agent-deadlines gate: the built-in, NO-MODEL check behind an agent's wake_deadline_within.
// Plain Node, no dependencies beyond the repo's own pure helpers.
//
// Contract (the scheduler runs this before each fire of a `Gate: builtin:agent-deadlines` task,
// cwd = data root; same as CONFIG/gates/ambient-watch.mjs):
//   node agent-deadlines.mjs           check mode
//     - prints NOTHING, exit 0      -> no deadline to wake for, skip the tick
//     - prints ONE JSON object      -> { agent, deadlines: [{ date, what, daysLeft }] }; the
//                                      proposed seen-state is written to the sidecar
//     - any error                   -> throws, non-zero exit, nothing on stdout
//   node agent-deadlines.mjs --commit  after a successful fire: atomically replaces the
//                                      committed state with the sidecar. Error if it is missing.
// A deadline fires when it is 0..N days away (N = the agent's wake_deadline_within) and its
// `date|text` is not in the committed state: once per deadline. A fire that never started is
// not committed, so it fires again on the next tick.
//
// Env:
//   EXSECAI_DATA_DIR    required, the data root
//   EXSECAI_GATE_TASK   required, the task name the scheduler is gating ("AGENTS/agent-x-deadline.md")
//   AGENT_GATE_TODAY    optional YYYY-MM-DD, overrides today (tests)
//
// State: AGENTS/<slug>/runs/deadline-state.json  { "seen": ["<date>|<text>", ...] }
//        AGENTS/<slug>/runs/deadline-state.next.json  (the sidecar)

import fs from 'node:fs';
import path from 'node:path';
import { agentFile, memoryFile, runsDir } from '../core/agent-pack.js';
import { parseAgentFile } from '../core/agent-file.js';
import { parseTaskField } from '../core/parse-task.js';
import { parseDeadlines, daysUntil } from '../core/agent-wake.js';

const dataDir = process.env.EXSECAI_DATA_DIR;
if (!dataDir) throw new Error('EXSECAI_DATA_DIR is not set');
const taskName = process.env.EXSECAI_GATE_TASK;
if (!taskName) throw new Error('EXSECAI_GATE_TASK is not set (the scheduler passes the gated task name)');

const taskFile = path.join(dataDir, 'TASKS', taskName);
const slug = parseTaskField(fs.readFileSync(taskFile, 'utf8'), 'Agent Wake');
if (!slug) throw new Error(`${taskFile} has no "Agent Wake:" header; this gate only serves generated agent wake tasks`);

const agentsDir = path.join(dataDir, 'AGENTS');
const stateDir = runsDir(agentsDir, slug);
const committedPath = path.join(stateDir, 'deadline-state.json');
const sidecarPath = path.join(stateDir, 'deadline-state.next.json');

function writeAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function commit() {
  if (!fs.existsSync(sidecarPath)) throw new Error(`--commit: sidecar missing: ${sidecarPath}`);
  JSON.parse(fs.readFileSync(sidecarPath, 'utf8')); // refuse to commit a corrupt sidecar
  fs.renameSync(sidecarPath, committedPath);
}

function check() {
  const { frontmatter } = parseAgentFile(fs.readFileSync(agentFile(agentsDir, slug), 'utf8'));
  const within = /^(\d+)d$/.exec(frontmatter.wake_deadline_within || '');
  if (!within) throw new Error(`agent "${slug}": wake_deadline_within must look like 3d, got "${frontmatter.wake_deadline_within || ''}"`);
  const today = process.env.AGENT_GATE_TODAY || new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error(`AGENT_GATE_TODAY must be YYYY-MM-DD, got "${today}"`);

  const seen = fs.existsSync(committedPath) ? JSON.parse(fs.readFileSync(committedPath, 'utf8')).seen : [];
  if (!Array.isArray(seen)) throw new Error(`${committedPath}: "seen" must be an array`);

  const keyOf = (d) => `${d.date}|${d.what}`;
  const fresh = parseDeadlines(fs.readFileSync(memoryFile(agentsDir, slug), 'utf8'))
    .map((d) => ({ ...d, daysLeft: daysUntil(today, d.date) }))
    .filter((d) => d.daysLeft >= 0 && d.daysLeft <= Number(within[1]) && !seen.includes(keyOf(d)));
  if (!fresh.length) return;

  writeAtomic(sidecarPath, { seen: [...seen, ...fresh.map(keyOf)] });
  process.stdout.write(JSON.stringify({ agent: slug, deadlines: fresh }));
}

if (process.argv.includes('--commit')) commit();
else check();
