// Test helper: write a VALID agent pack (AGENTS/<slug>/agent.md) into a temp agents dir.
// Every key present, the five body sections, a real ISO date in an owner's Goals --
// the shape scripts/core/agent-pack-validate.js requires. Pass `persona` to put a
// marker in the prompt body a test can look for.
import fs from 'fs';
import path from 'path';
import { newAgentMemoryText } from '../../scripts/core/agent-memory.js';

/**
 * @param {{ persona?: string, kind?: string, description?: string, skills?: string }} [o]
 * @returns {string} agent.md text
 */
export function agentText({ persona = 'You help.', kind = 'specialist', description = 'A test agent.', skills = '' } = {}) {
  return [
    '---',
    `description: ${description}`,
    `kind: ${kind}`,
    'private: false',
    'budget_runs_per_week: 0',
    'wake_schedule:',
    'wake_email:',
    'wake_email_account:',
    'wake_deadline_within:',
    `skills: ${skills}`,
    'color: #64748b',
    '---',
    '# Agent: Test',
    '',
    '## Persona',
    persona,
    '',
    '## Rules',
    '- Be brief.',
    '',
    '## Goals',
    '- Finish by 2026-12-31.',
    '',
    '## Do without asking',
    'Read and draft.',
    '',
    '## Ask me first',
    'Send anything to a person.',
    '',
  ].join('\n');
}

/**
 * Write AGENTS/<slug>/agent.md and a valid MEMORY.md under agentsDir (created as needed).
 * @param {string} agentsDir
 * @param {string} slug
 * @param {string | Parameters<typeof agentText>[0]} [content] full text, or agentText options
 * @param {{ memory?: boolean | string }} [opts] `memory: false` writes no MEMORY.md; a string is written as its text
 * @returns {string} the agent.md path
 */
export function writePack(agentsDir, slug, content = {}, { memory = true } = {}) {
  const dir = path.join(agentsDir, slug);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'agent.md');
  fs.writeFileSync(file, typeof content === 'string' ? content : agentText(content));
  if (memory !== false) {
    fs.writeFileSync(path.join(dir, 'MEMORY.md'),
      typeof memory === 'string' ? memory : newAgentMemoryText(slug, 'A test agent.', '2026-11-17'));
  }
  return file;
}
