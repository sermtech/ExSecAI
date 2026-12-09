/**
 * claude-seed -- shared helpers for seeding a FRESH Claude Code session with
 * prior context via `--append-system-prompt-file`.
 *
 * Native `claude --resume` is all-or-nothing: there is no "resume up to message
 * N". So whenever we need a Claude turn to run in a fresh native session that
 * still "remembers" a truncated transcript (rewind / fork / a re-seeded council
 * seat), we render that transcript into a system-prompt file and pass it once.
 * The single guard in claude-backend.js (`appendSystemPromptFile && !currentSessionId`)
 * ensures the file seeds ONLY the first post-rewind turn -- later turns --resume
 * the new session and must not re-append the transcript.
 *
 * ONE copy of writeAppendPromptFile lives here (DRY): council-sessions.js imports
 * it, as do the main-chat (agent-chat.js) and workspace (workspace-agent-manager.js)
 * rewind paths.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

/** ~12k chars, matching agent-bootstrap's SEED_MAX_CHARS / the continue-from-transcript cap. */
const SEED_MAX_CHARS = 12000;

let appendFileCounter = 0;

/**
 * Write append-system-prompt extras to an ephemeral OS-temp file; return its path.
 * (Dodges command-line arg-length limits.) Unique per call.
 * @param {string} text
 * @returns {string} absolute file path
 */
export function writeAppendPromptFile(text) {
  const dir = path.join(os.tmpdir(), 'exsecai-claude-seed');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `append-${Date.now().toString(36)}-${appendFileCounter++}.md`);
  fs.writeFileSync(file, text);
  return file;
}

/**
 * Render a {role,content}[] transcript into a readable "prior conversation" seed
 * for a fresh Claude session after a rewind/fork. Capped at SEED_MAX_CHARS,
 * dropping the OLDEST turns first (keep recent), then restored to natural order.
 * Returns '' for an empty/missing transcript (caller then passes no append file).
 * @param {Array<{role:string, content:string, kind?:string}>} messages
 * @returns {string}
 */
export function renderTranscriptForSeed(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return '';
  const formatted = [];
  let total = 0;
  // Newest-first so the trim drops the oldest turns; reversed back below.
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || typeof m.content !== 'string') continue;
    if (m.role !== 'user' && m.role !== 'assistant' && m.role !== 'system') continue;
    // A stored role copy may be stale; the caller sends the role fresh (agent-chat.js).
    if (m.kind === 'agent_role') continue;
    const label = m.role === 'user' ? 'User' : m.role === 'assistant' ? 'Assistant' : 'System';
    const line = `${label}: ${m.content}`;
    if (total + line.length > SEED_MAX_CHARS) break;
    total += line.length + 2;
    formatted.push(line);
  }
  if (formatted.length === 0) return '';
  formatted.reverse();
  return 'Prior conversation (continued after a rewind):\n'
    + 'The user rewound this chat. Below is the transcript up to the rewind point. '
    + 'Continue as if you produced these turns yourself.\n\n'
    + formatted.join('\n\n');
}
