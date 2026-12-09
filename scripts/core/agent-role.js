/**
 * agent-role.js -- the ONE loader of an agent for a prompt: `AGENTS/<slug>/agent.md`
 * plus its `MEMORY.md`.
 *
 * Agents are pack folders only (owner decision 2026-11-17, interviews/agents-fail-fast.md);
 * a flat `AGENTS/<name>.md` is refused with a message saying so. Rules each chosen
 * against a failure that already happened here:
 *
 * 1. A missing agent THROWS on every surface. A silently absent persona is
 *    indistinguishable from a working one until you read the transcript.
 * 2. An invalid pack THROWS, naming every error the validator found
 *    (`agent-pack-validate.js`): a half-configured agent must not run.
 * 3. Over the cap THROWS; it never truncates. A prompt cut mid-sentence keeps the
 *    abilities it grants and loses the constraints that follow them.
 * 4. `MEMORY.md` is part of the pack: a missing file or a missing section THROWS with
 *    the other errors (`agent-memory.js`). Over its 16 KB cap is not an error; the
 *    prompt block carries a note instead.
 * 5. Frontmatter is parsed and STRIPPED (`agent-file.js`). Metadata that leaks into
 *    a prompt reads as instructions.
 *
 * Skills are not checked here (a missing skill is a warning that never stops an
 * agent); `agent-check` and the agent list report them.
 */
import fs from 'fs';
import { parseAgentFile } from './agent-file.js';
import { validatePack } from './agent-pack-validate.js';
import { validateAgentMemory, renderMemoryBlock } from './agent-memory.js';
import { agentFile, memoryFile, oldFlatRoleFile } from './agent-pack.js';
import { loadAgentSkills } from './agent-skills.js';
import { renderSkillsBlock } from './agent-skill-file.js';

/**
 * Ceiling on the role text injected into a system prompt. Must clear the largest
 * real agent body with headroom. Overridable per call, and by the
 * `agent_role_max_chars` advanced setting at the call sites.
 */
export const DEFAULT_AGENT_ROLE_MAX_CHARS = 24000;

/**
 * The system-prompt block a chat's role is sent as, on both harnesses, followed by
 * the agent's memory block and its skills block. A chat re-reads its agent files at every session start
 * (agent-chat.js), so an edit to either file reaches existing chats; the copy stored
 * in the chat's history is for display and is never seeded.
 *
 * @param {string} agentName the pack slug
 * @param {string} body the role text (`loadAgentRole(...).body`)
 * @param {string} memory the agent's MEMORY.md text (`loadAgentRole(...).memory`)
 * @param {{own: Array<{name: string, description: string}>, shared: Array<{name: string, description?: string}>}} [skills]
 *   `loadAgentRole(...).skills`; absent: nothing to list, only the propose-a-skill instruction
 * @returns {string}
 */
export function renderAgentRoleBlock(agentName, body, memory, skills) {
  if (!skills || !Array.isArray(skills.own) || !Array.isArray(skills.shared)) {
    throw new TypeError('renderAgentRoleBlock: pass the loaded skills ({ own, shared }) from loadAgentRole');
  }
  return `\n--- Your agent role (AGENTS/${agentName}/agent.md) ---\n${body}\n--- End agent role ---\n`
    + renderMemoryBlock(`AGENTS/${agentName}/MEMORY.md`, memory)
    + renderSkillsBlock(agentName, skills.own, skills.shared);
}

/** A file's text, or null when it does not exist; any other error throws. @param {string} file */
function readIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return null;
    throw e;
  }
}

/**
 * Load one agent pack for a prompt.
 *
 * @param {string} agentsDir the AGENTS directory (DATA_ROOT/AGENTS)
 * @param {string} agentName the pack slug
 * @param {{maxChars?: number, skillRoots?: Array<{dir: string, source: string, editable: boolean}>}} [opts]
 *   skillRoots: where the shared skills are found (default: the app's and the global ones)
 * @returns {{frontmatter: Record<string,string>, body: string, memory: string, skills: {own: Array<{name: string, description: string}>, shared: Array<{name: string, description: string}>}}}
 *   An empty name yields an empty result -- "no persona" is a legal choice, not
 *   an error, and is the correct value for a task that names no agent.
 * @throws if the name is not a pack name, the pack is missing (or is an old flat
 *   file), or the validator finds an error in agent.md (the cap included) or MEMORY.md.
 */
export function loadAgentRole(agentsDir, agentName, opts = {}) {
  if (!agentName) return { frontmatter: {}, body: '', memory: '', skills: { own: [], shared: [] } };

  const maxChars = opts.maxChars ?? DEFAULT_AGENT_ROLE_MAX_CHARS;
  const text = readIfExists(agentFile(agentsDir, agentName));
  if (text === null) {
    if (fs.existsSync(oldFlatRoleFile(agentsDir, agentName))) {
      throw new Error(
        `AGENTS/${agentName}.md is an old flat role file; agents are folders now ` +
        `(AGENTS/${agentName}/agent.md, docs/architecture/agent-pack.md)`
      );
    }
    throw new Error(
      `Agent not found: AGENTS/${agentName}/agent.md -- check the Agent: field (or the agent you picked)`
    );
  }
  const memory = readIfExists(memoryFile(agentsDir, agentName));

  const agentErrors = validatePack({ slug: agentName, agentText: text, availableSkills: null, maxBodyChars: maxChars })
    .filter((f) => f.level === 'error');
  const memoryErrors = validateAgentMemory(memory);
  if (agentErrors.length || memoryErrors.length) {
    throw new Error(
      `AGENTS/${agentName}/${agentErrors.length ? 'agent.md' : 'MEMORY.md'} is not a valid agent: ` +
      [
        ...agentErrors.map((f) => `${f.where}: ${f.message}`),
        ...memoryErrors.map((f) => `MEMORY.md ${f.where}: ${f.message}`),
      ].join('; ') +
      ` (run: node scripts/agent-check.js ${agentName})`
    );
  }
  const parsed = parseAgentFile(text);
  return {
    ...parsed,
    memory: /** @type {string} */ (memory),
    skills: loadAgentSkills(agentsDir, agentName, parsed.frontmatter.skills, opts.skillRoots),
  };
}
