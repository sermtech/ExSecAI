/**
 * P6 end-to-end smoke on a THROWAWAY data root.
 *
 * Seeds AGENTS/, TASKS/ and MEMORY/knowledge/<domain>/playbook.md in a temp dir,
 * then drives the exact helper chain `supervisor.js#processTask` uses -- the same
 * readers, in the same order -- and asserts on what a real run would actually put
 * in front of the model:
 *
 *   1. the assembled system-prompt block carries the playbook, once a task
 *      names a Domain (or its agent does), and is unchanged when neither does;
 *   2. the reflection prompt carries `- Agent: <name>` from the task's Agent:;
 *   3. an insight written in that template's shape parses back attributed.
 *
 * NO MODEL IS CALLED. This asserts on the PROMPT TEXT and on a parseInsights
 * round-trip, which is the honest stand-in; whether a model obeys the template
 * is not measured here.
 *
 *   node test/manual/p6-domain-attribution-smoke.mjs
 */
import fs from 'fs';
import path from 'path';
import os from 'os';
import { parseTaskField } from '../../scripts/core/parse-task.js';
import { loadAgentRole } from '../../scripts/core/agent-role.js';
import { getDomainPlaybookSection, appendContextBlocks } from '../../scripts/supervisor/task-config.js';
import { generateReflectionPrompt, parseInsights } from '../../scripts/supervisor/self-evolution.js';

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' -- ' + detail : ''}`); }
}

// --- seed a throwaway root -------------------------------------------------
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p6-smoke-'));
const agentsDir = path.join(root, 'AGENTS');
const memoryDir = path.join(root, 'MEMORY');
const tasksDir = path.join(root, 'TASKS', 'SMOKE');
fs.mkdirSync(agentsDir, { recursive: true });
fs.mkdirSync(tasksDir, { recursive: true });
fs.mkdirSync(path.join(memoryDir, 'knowledge', 'health'), { recursive: true });
fs.mkdirSync(path.join(memoryDir, 'evolution'), { recursive: true });

fs.writeFileSync(path.join(agentsDir, 'health-coach.md'),
  '---\ndomain: health\n---\n\n# health-coach\n\n## Role\nAdvises on health habits.\n');
fs.writeFileSync(path.join(agentsDir, 'plain-agent.md'), '# plain-agent\n\n## Role\nNo bindings at all.\n');
fs.writeFileSync(path.join(memoryDir, 'knowledge', 'health', 'playbook.md'),
  '# Health playbook\n\n- Always ask about sleep before anything else.\n');

const tasks = {
  'domain-task.md': 'Status: Pending\nAgent: plain-agent\nDomain: health\n\n# Domain task\n',
  'agent-domain-task.md': 'Status: Pending\nAgent: health-coach\n\n# Agent-domain task\n',
  'bare-task.md': 'Status: Pending\n\n# Bare task\n',
  'no-playbook-task.md': 'Status: Pending\nAgent: plain-agent\nDomain: finance\n\n# No playbook\n',
};
for (const [name, text] of Object.entries(tasks)) fs.writeFileSync(path.join(tasksDir, name), text);

console.log(`throwaway root: ${root}\n`);

/** The supervisor's own chain, verbatim in order. */
function assemble(taskFile) {
  const content = fs.readFileSync(path.join(tasksDir, taskFile), 'utf8');
  const agentName = parseTaskField(content, 'Agent');
  const { frontmatter, body } = loadAgentRole(agentsDir, agentName);
  const agentSection = body ? `\nAgent Role:\n${body}` : '';
  const playbookSection = getDomainPlaybookSection(content, frontmatter, memoryDir);
  const prompt = appendContextBlocks(['BASE'], ['', agentSection, '', playbookSection, '']);
  return { content, agentName, prompt };
}

// --- 1. playbook injection -------------------------------------------------
console.log('Domain -> playbook injection');
const a = assemble('domain-task.md');
check('task Domain: injects the playbook', a.prompt.join('\n').includes('Always ask about sleep'));
check('the block names the domain', a.prompt.join('\n').includes('Domain Playbook (health):'));

const b = assemble('agent-domain-task.md');
check('agent domain: injects the playbook when the task names none',
  b.prompt.join('\n').includes('Always ask about sleep'));

const c = assemble('bare-task.md');
check('a task with no Domain and no agent leaves the prompt untouched',
  JSON.stringify(c.prompt) === JSON.stringify(['BASE']), JSON.stringify(c.prompt));

const d = assemble('no-playbook-task.md');
check('a domain with no playbook.md injects nothing and does not throw',
  !d.prompt.join('\n').includes('Domain Playbook'));

// --- 2. reflection attribution --------------------------------------------
console.log('\nAgent: -> insight attribution');
const reflection = generateReflectionPrompt('domain-task', 'Completed', '12.0', '$0.01',
  { agentName: a.agentName });
check('the reflection prompt names the task agent', /^- Agent: plain-agent$/m.test(reflection));

const bare = generateReflectionPrompt('bare-task', 'Completed', '12.0', '$0.01',
  { agentName: c.agentName });
check('a task with no Agent: emits no Agent line', !/Agent:/.test(bare));

// --- 3. round-trip through the real store ----------------------------------
console.log('\ninsights.md round-trip');
const marker = 'in this format:\n';
const at = reflection.indexOf(marker, reflection.indexOf('evolution/insights.md'));
const rest = reflection.slice(at + marker.length);
const template = rest.slice(0, rest.indexOf('\n\n[1-3 sentence description]'));
fs.writeFileSync(path.join(memoryDir, 'evolution', 'insights.md'),
  template.replace('## [Type]: [Short Title]', '## Pattern: Ask about sleep first')
  + '\n\nIt reorders the whole conversation.\n');

const parsed = parseInsights(memoryDir);
check('exactly one insight parsed', parsed.length === 1, String(parsed.length));
check('it is attributed to plain-agent', parsed[0]?.agent === 'plain-agent', String(parsed[0]?.agent));
check('its context survived', parsed[0]?.context === 'domain-task', String(parsed[0]?.context));

console.log(`\n${pass}/${pass + fail} checks passed`);
fs.rmSync(root, { recursive: true, force: true });
process.exit(fail === 0 ? 0 : 1);
