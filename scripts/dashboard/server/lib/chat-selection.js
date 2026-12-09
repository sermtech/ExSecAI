/**
 * Resolve the harness (backend) + model that the dashboard chat interface is
 * currently set to, read from the SAME persisted settings the chat UI writes:
 * CONFIG/advanced-settings.json.
 *
 *   chat_backend           'pi' (default) | 'claude-code'   (Settings' "Default harness for new chats"; an in-chat
 *                          harness pick no longer writes it -- chat UX plan E, 2026-10-29)
 *   Pi model:      chat_model_override -> default_model     (chat model picker / reload_model)
 *   Claude model:  chat_claude_model  -> claude_code_default_model  (chat Claude model input)
 *
 * These keys are exactly what agent-chat.js persists when the user switches
 * backend or model in the chat, so reading them here makes any consumer honor
 * "the same harness/model chosen on the chat interface" -- across restarts too.
 */

import path from 'node:path';
import { readJsonFile } from '../../../core/file-ops.js';

export function resolveChatBackendModel(projectRoot, settings) {
  const s = settings || readJsonFile(path.join(projectRoot, 'CONFIG', 'advanced-settings.json'), {}) || {};
  const backend = s.chat_backend === 'claude-code' ? 'claude-code' : 'pi';
  const model = backend === 'claude-code'
    ? (s.chat_claude_model || s.claude_code_default_model || null)
    : (s.chat_model_override || s.default_model || null);
  return { backend, model };
}
