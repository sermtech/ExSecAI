/**
 * The one definition of the agent-session record a terminal's agent hook leaves for the
 * terminal host: `<terminal dir>/agent-session.json` (plan: docs/plans/2026-11-13-terminal-auto-resume-plan.md,
 * Part C). Node builtins only: the hook CLI, the OpenCode plugin and the Pi extension all import it.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteAsync } from '../../core/file-ops.js';

export const AGENT_SESSION_FILE = 'agent-session.json';
export const AGENT_NAMES = ['claude', 'codex', 'opencode', 'pi'];

const INPUT_KEYS = new Set(['agent', 'sessionId', 'sessionFile', 'cwd', 'source']);

function requireString(record, key) {
  if (typeof record[key] !== 'string' || record[key] === '') {
    throw new Error(`agent session: ${key} must be a non-empty string`);
  }
}

/**
 * Atomically write `<dir>/agent-session.json`.
 * @param {string} dir the terminal directory (must exist)
 * @param {{agent: string, sessionId: string, sessionFile?: string, cwd: string, source: string}} record
 * @returns {Promise<{agent: string, sessionId: string, sessionFile?: string, cwd: string, source: string, at: number}>}
 */
export async function writeAgentSession(dir, record) {
  if (typeof dir !== 'string' || dir === '') throw new Error('agent session: dir must be a non-empty string');
  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    throw new Error('agent session: record must be an object');
  }
  for (const key of Object.keys(record)) {
    if (!INPUT_KEYS.has(key)) throw new Error(`agent session: unknown field ${key}`);
  }
  if (!AGENT_NAMES.includes(record.agent)) {
    throw new Error(`agent session: agent must be one of ${AGENT_NAMES.join('|')}`);
  }
  requireString(record, 'sessionId');
  requireString(record, 'cwd');
  requireString(record, 'source');
  if (record.sessionFile !== undefined) requireString(record, 'sessionFile');
  const out = { agent: record.agent, sessionId: record.sessionId };
  if (record.sessionFile !== undefined) out.sessionFile = record.sessionFile;
  out.cwd = record.cwd;
  out.source = record.source;
  out.at = Date.now();
  await atomicWriteAsync(path.join(dir, AGENT_SESSION_FILE), `${JSON.stringify(out)}\n`);
  return out;
}

/**
 * @param {string} dir
 * @returns {Promise<object|null>} the parsed record, or null when the file is absent
 */
export async function readAgentSession(dir) {
  let text;
  try {
    text = await fs.readFile(path.join(dir, AGENT_SESSION_FILE), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  return JSON.parse(text);
}
