/**
 * Self-evolution module: structured reflection, insight scoring, and pruning.
 */
import fs from 'fs';
import path from 'path';
import { atomicWrite } from '../core/file-ops.js';

/**
 * Build the common insight block used by all reflection prompt generators.
 *
 * `agentName` produces the `- Agent:` line that `parseInsightSections` reads and
 * `GET /api/agents/:name/insights` filters on. An unknown agent OMITS THE LINE
 * ENTIRELY -- never an empty value, never a placeholder -- because absence is
 * the contract for "unattributed" and every insight written before attribution
 * existed is in exactly that state. Only the insights.md template carries it;
 * knowledge/skills.md is a permanent reference the insight parser never reads.
 *
 * @param {string} id - Insight ID (e.g. 'ins_1712345678')
 * @param {string} date - ISO date string (YYYY-MM-DD)
 * @param {string} context - Context label for the insight
 * @param {string} insightQuestion - Domain-specific question about what was learned
 * @param {string|null} [agentName] - the agent that ran this, when one is known
 * @returns {string}
 */
function buildInsightBlock(id, date, context, insightQuestion, agentName = null) {
  const agentLine = typeof agentName === 'string' && agentName.trim()
    ? `\n- Agent: ${agentName.trim()}`
    : '';
  return `2. **Insight** (optional): ${insightQuestion}
   If yes, use the memory_write tool to record ONE insight. The destination depends on the type:

   **For Skill** (a repeatable 3+ step procedure): write to "knowledge/skills.md" in this format:
## Skill: [Short Title]
- Date: ${date}
- Context: ${context}

Trigger: [when to use this]
Steps:
1. [step one]
2. [step two]
3. [step three]
Example: [from this session]

   **For Pattern, Failure, or Preference**: write to "evolution/insights.md" in this format:
## [Type]: [Short Title]
- ID: ${id}
- Date: ${date}
- Context: ${context}${agentLine}
- Score: 0
- Uses: 0

[1-3 sentence description]

   Type definitions:
   - **Skill**: A repeatable 3+ step sequence you used (permanent reference -- stays forever)
   - **Pattern**: A reusable approach that worked well (scored, pruned over time)
   - **Failure**: A mistake to avoid in the future (scored, pruned over time)
   - **Preference**: A user preference or tool configuration that matters (scored, pruned over time)

   If nothing noteworthy was learned, skip the memory_write and just provide the Self-Score.`;
}

/**
 * Append the optional User Learning step to a reflection prompt.
 *
 * @param {string} date - ISO date string (YYYY-MM-DD)
 * @param {boolean} includeUserLearning
 * @returns {string} The suffix to append (empty string if disabled)
 */
function userLearningSuffix(date, includeUserLearning) {
  if (!includeUserLearning) return '';
  return `

3. **User Learning** (optional): Did you observe something NEW and DURABLE about this specific user -- their goals, working style, domain expertise, constraints, or preferences -- that is NOT already in your context files?
   If yes, append ONE bullet to "knowledge/personal/learnings.md" using memory_write:
   Format: "- [${date}]: [one factual sentence about the user]"
   Rules: Skip if already documented. Skip if temporary or task-specific. Skip if unsure.
   IMPORTANT: This is about the USER (who they are, what they want), NOT about tools, tasks, or system behavior. Tool/system learnings belong in insights (step 2 above).`;
}

/** Generate a timestamp-based insight ID and today's ISO date. */
function makeInsightMeta() {
  const now = new Date();
  const date = now.toISOString().slice(0, 10);
  const id = `ins_${Math.floor(now.getTime() / 1000)}`;
  return { date, id };
}

/**
 * Generate a structured reflection prompt for post-task self-evaluation.
 * The agent writes insights via the memory_write tool to evolution/insights.md.
 *
 * @param {string} taskName
 * @param {string} taskStatus - 'Completed' or 'Failed'
 * @param {string} durationSec - e.g. '42.5'
 * @param {string} costStr - e.g. '$0.0312' or 'N/A'
 * @param {{ includeUserLearning?: boolean, agentName?: string|null }} [opts]
 *   `agentName` is the task's `Agent:` field; omitted, the insight is unattributed.
 * @returns {string}
 */
export function generateReflectionPrompt(taskName, taskStatus, durationSec, costStr, { includeUserLearning = false, agentName = null } = {}) {
  const { date, id } = makeInsightMeta();

  return `You just finished the task "${taskName}" (${taskStatus}, ${durationSec}s, ${costStr}).

Reflect briefly:

1. **Self-Score** (1-5): How well did you accomplish the task?
   Reply with exactly: Self-Score: N

${buildInsightBlock(id, date, taskName, 'Did you learn a reusable pattern, discover a failure mode, note a user preference, or identify a repeatable skill?', agentName)}${userLearningSuffix(date, includeUserLearning)}`;
}

/**
 * Parse self-evaluation score from agent response.
 * Looks for "Self-Score: N" where N is 1-5.
 *
 * @param {string} response - Agent's text response
 * @returns {number|null} Score 1-5, or null if not found/invalid
 */
export function parseSelfScore(response) {
  if (!response) return null;
  const match = response.match(/Self-Score:\s*(\d)(?:\s*\/\s*5)?/i);
  if (!match) return null;
  const score = parseInt(match[1], 10);
  if (score < 1 || score > 5) return null;
  return score;
}

/**
 * Update an insight's Score (and Uses on upvote) in evolution/insights.md.
 *
 * @param {string} memoryDir - Absolute path to MEMORY/
 * @param {string} insightId - e.g. 'ins_1712345678'
 * @param {number} delta - +1 for upvote, -1 for downvote
 * @returns {{ found: boolean, newScore: number }}
 */
export function updateInsightScore(memoryDir, insightId, delta) {
  const filePath = path.join(memoryDir, 'evolution', 'insights.md');
  if (!fs.existsSync(filePath)) return { found: false, newScore: 0 };

  let content = fs.readFileSync(filePath, 'utf8');

  // Find the insight by ID
  const idPattern = new RegExp(`^- ID:\\s*${escapeRegex(insightId)}\\s*$`, 'm');
  if (!idPattern.test(content)) return { found: false, newScore: 0 };

  // Update Score field (anchored to stop at next ## section header to avoid cross-boundary matches)
  let newScore = 0;
  const scorePattern = new RegExp(
    `(- ID:\\s*${escapeRegex(insightId)}(?:(?!^## )[\\s\\S])*?- Score:\\s*)([-\\d]+)`,
    'm',
  );
  content = content.replace(scorePattern, (match, prefix, scoreStr) => {
    newScore = parseInt(scoreStr, 10) + delta;
    return `${prefix}${newScore}`;
  });

  // Increment Uses on upvote (anchored to same section boundary)
  if (delta > 0) {
    const usesPattern = new RegExp(
      `(- ID:\\s*${escapeRegex(insightId)}(?:(?!^## )[\\s\\S])*?- Uses:\\s*)(\\d+)`,
      'm',
    );
    content = content.replace(usesPattern, (match, prefix, usesStr) => {
      return `${prefix}${parseInt(usesStr, 10) + 1}`;
    });
  }

  atomicWrite(filePath, content);
  return { found: true, newScore };
}

/**
 * Parse insight sections from raw content string.
 *
 * `agent` is null when the section carries no `- Agent:` line. Every insight
 * written before attribution existed is in that state, so absence means
 * "unattributed" and must stay distinguishable from "attributed to nobody" --
 * the Expert Page counts them out loud rather than showing an empty list.
 *
 * @param {string} content - Raw file content
 * @returns {Array<{id: string, date: string, context: string, agent: string|null, score: number, uses: number, type: string, title: string}>}
 */
function parseInsightSections(content) {
  const insights = [];
  const sections = content.split(/^(?=## )/m);
  for (const section of sections) {
    const headerMatch = section.match(/^## (\w+):\s*(.+)/);
    if (!headerMatch) continue;

    const idMatch = section.match(/^- ID:\s*(\S+)/m);
    if (!idMatch) continue;

    insights.push({
      id: idMatch[1],
      date: (section.match(/^- Date:\s*(\S+)/m) || [])[1] || '',
      context: (section.match(/^- Context:\s*(.+)/m) || [])[1]?.trim() || '',
      agent: (section.match(/^- Agent:\s*(.+)/m) || [])[1]?.trim() || null,
      score: parseInt((section.match(/^- Score:\s*([-\d]+)/m) || [])[1] || '0', 10),
      uses: parseInt((section.match(/^- Uses:\s*(\d+)/m) || [])[1] || '0', 10),
      type: headerMatch[1],
      title: headerMatch[2].trim(),
    });
  }
  return insights;
}

/**
 * Parse all insights from evolution/insights.md into structured objects.
 *
 * @param {string} memoryDir - Absolute path to MEMORY/
 * @returns {Array<{id: string, date: string, context: string, agent: string|null, score: number, uses: number, type: string, title: string}>}
 */
export function parseInsights(memoryDir) {
  const filePath = path.join(memoryDir, 'evolution', 'insights.md');
  if (!fs.existsSync(filePath)) return [];
  return parseInsightSections(fs.readFileSync(filePath, 'utf8'));
}

/**
 * Prune expired and low-scoring insights from evolution/insights.md.
 *
 * Removes:
 * - Insights older than maxAgeDays with Score <= 0
 * - Beyond maxInsights cap (lowest score first, then oldest)
 *
 * @param {string} memoryDir
 * @param {{ maxInsights?: number, maxAgeDays?: number, now?: Date }} options
 *   `now` overrides the reference clock for the age cutoff (defaults to the
 *   real current time); injected by tests so age-based pruning is deterministic.
 * @returns {{ removed: number, remaining: number }}
 */
export function pruneInsights(memoryDir, { maxInsights = 50, maxAgeDays = 90, now = new Date() } = {}) {
  const filePath = path.join(memoryDir, 'evolution', 'insights.md');
  if (!fs.existsSync(filePath)) return { removed: 0, remaining: 0 };

  const content = fs.readFileSync(filePath, 'utf8');
  const insights = parseInsightSections(content);
  if (insights.length === 0) return { removed: 0, remaining: 0 };

  const cutoff = new Date(now.getTime() - maxAgeDays * 24 * 60 * 60 * 1000);

  // Filter out expired low-score insights
  let kept = insights.filter(ins => {
    return !(new Date(ins.date) < cutoff && ins.score <= 0);
  });

  // Enforce max cap: keep highest score, then most recent
  if (kept.length > maxInsights) {
    kept.sort((a, b) => b.score - a.score || b.date.localeCompare(a.date));
    kept = kept.slice(0, maxInsights);
  }

  const removed = insights.length - kept.length;
  if (removed === 0) return { removed: 0, remaining: insights.length };

  // Rebuild file: keep only sections whose IDs survived
  const keepIds = new Set(kept.map(i => i.id));
  const sections = content.split(/^(?=## )/m);
  const newSections = sections.filter(section => {
    const idMatch = section.match(/^- ID:\s*(\S+)/m);
    return !idMatch || keepIds.has(idMatch[1]);
  });

  atomicWrite(filePath, newSections.join(''));
  return { removed, remaining: kept.length };
}

/**
 * Generate a reflection prompt for chat sessions.
 *
 * DELIBERATELY UNATTRIBUTED, and this is a decision rather than an omission.
 * Chat's `set_agent` only appends `[Agent switched to X]` to the transcript and
 * broadcasts; no object anywhere stores the selected agent. The only durable
 * record is that display string, and a rule encoded in prose is not a rule. The
 * two candidate homes both fail: a connection-scoped local has the wrong
 * lifetime (two tabs disagree, a reload loses it), and the lane record in
 * ChatSessionManager would need clearing at every one of the six sites that
 * assign `lane.chatId` -- miss one and an insight is attributed to an agent that
 * had nothing to do with it. Wrong attribution is worse than none, because the
 * endpoint's contract makes absence honest and presence authoritative. Giving
 * chat a real answer means persisting the agent on the chat record (as
 * `fastOverride` already is), which is a new stored field, not this change.
 *
 * @param {number} messageCount - Number of messages in the session
 * @param {string} sessionDurationSec - Session duration in seconds
 * @param {{ includeUserLearning?: boolean }} [opts]
 * @returns {string}
 */
export function generateChatReflectionPrompt(messageCount, sessionDurationSec, { includeUserLearning = false } = {}) {
  const { date, id } = makeInsightMeta();

  return `This chat session is ending (${messageCount} messages, ${sessionDurationSec}s).

Reflect briefly:

1. **Self-Score** (1-5): How helpful were you in this conversation?
   Reply with exactly: Self-Score: N

${buildInsightBlock(id, date, 'chat-session', 'Did you discover a user preference, a reusable pattern, a failure mode you should avoid, or a skill to remember?')}${userLearningSuffix(date, includeUserLearning)}`;
}

/**
 * Generate a reflection prompt for live-assist sessions.
 *
 * @param {number} chunkCount - Number of voice chunks processed
 * @param {string} sessionDurationSec - Session duration in seconds
 * @param {{ includeUserLearning?: boolean, agentName?: string|null }} [opts]
 *   `agentName` is the session config's agent; omitted, the insight is unattributed.
 * @returns {string}
 */
export function generateLiveAssistReflectionPrompt(chunkCount, sessionDurationSec, { includeUserLearning = false, agentName = null } = {}) {
  const { date, id } = makeInsightMeta();

  return `This live-assist session is ending (${chunkCount} voice chunks, ${sessionDurationSec}s).

Reflect briefly:

1. **Self-Score** (1-5): How effective was the live assistance?
   Reply with exactly: Self-Score: N

${buildInsightBlock(id, date, 'live-assist-session', 'Did you discover a user preference, workflow pattern, communication style, or voice-interaction technique?', agentName)}${userLearningSuffix(date, includeUserLearning)}`;
}

/**
 * Run a reflection prompt on a session with timeout. Non-throwing.
 *
 * @param {object} session - Agent session with .prompt() method
 * @param {string} reflectionPrompt - The reflection prompt text
 * @param {number} timeoutMs - Timeout in milliseconds
 * @returns {Promise<{selfScore: number|null}|null>} Result or null on failure
 */
export async function runReflection(session, reflectionPrompt, timeoutMs) {
  try {
    let tid;
    const response = await Promise.race([
      session.prompt(reflectionPrompt).finally(() => clearTimeout(tid)),
      new Promise((_, reject) => {
        tid = setTimeout(() => {
          try { session.abort(); } catch { /* ignore */ }
          reject(new Error(`Reflection timed out after ${Math.round(timeoutMs / 1000)}s`));
        }, timeoutMs);
      }),
    ]);
    const selfScore = parseSelfScore(typeof response === 'string' ? response : '');
    return { selfScore };
  } catch (err) {
    console.warn('[Self-Evolution] Reflection failed:', err.message);
    return null;
  }
}

/** Escape special regex characters in a string. */
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
