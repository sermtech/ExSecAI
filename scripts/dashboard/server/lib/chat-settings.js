/**
 * The ONE definition of "change a chat setting": which keys, what is legal, and how the
 * change is actually applied to the LIVE session.
 *
 * WHY IT IS SHAPED THIS WAY. On 2026-08-02 the agent was asked to switch the chat
 * backend, had no tool for it, and improvised `curl -X PUT` against the owner's live
 * dashboard, writing `chat_backend: "claude"` -- a value nothing accepts
 * (`agent-chat.js:575` matches only `'claude-code'` and silently coerces the rest to
 * `'pi'`) -- and reported success.
 *
 * The first fix gave the chat agent a tool holding the in-process
 * `ChatSessionManager`. That worked and was NOT agent-agnostic: the Claude lane's tools
 * come from the MCP server, a SEPARATE PROCESS with no handle on that singleton, so the
 * tool was absent exactly where the owner most wanted parity. Memory does not hit this
 * because its work is self-contained (LanceDB + files) and therefore travels over MCP;
 * swapping a live backend lane does not travel.
 *
 * The layer every harness genuinely shares is HTTP. So this module holds the rules, the
 * REST route holds the door, and any caller -- Pi in-process, the MCP server, a
 * supervisor task, a subagent, a council seat, Telegram, curl -- reaches the same
 * behaviour through the same endpoint. The agent's original instinct to call the API
 * was right; what was missing was an endpoint that did the job.
 *
 * `applyChatSetting` re-validates rather than trusting its caller, so the route and any
 * future in-process caller cannot drift apart.
 */
// The backend NAMES are the one part of this that a second validator also needs: the
// REST persistence route validates `chat_backend` too and cannot import this module
// (it would load the whole chat stack). See chat-backends.js.
import { CHAT_BACKENDS } from './chat-backends.js';

/**
 * Keys that can be both validated AND applied here. Nothing else is settable.
 *
 * `chat_model_override` -- the PI lane's model -- was added on 2026-08-03 after a live
 * test failed in the way this module exists to prevent. Asked to switch the chat model
 * while the backend was `pi`, the agent reached for `settings_set`, found only the
 * backend and the CLAUDE model on offer, wrote the Pi model id into the Claude key, and
 * reported success. Nothing changed. Omitting a key the user will obviously ask for is
 * worse than having no tool at all: the tool steers a confident wrong write instead of
 * letting the agent go find the API.
 */
export const CHAT_SETTING_KEYS = ['chat_backend', 'chat_claude_model', 'chat_model_override'];

/**
 * @returns {string|null} an error message, or null when acceptable
 */
export function validateChatSetting(key, value) {
  if (key === 'chat_backend') {
    return CHAT_BACKENDS.includes(value)
      ? null
      : `chat_backend must be one of ${CHAT_BACKENDS.map((b) => `"${b}"`).join(' or ')}, got ${JSON.stringify(value)}`;
  }
  if (key === 'chat_claude_model' || key === 'chat_model_override') {
    return (value === null || typeof value === 'string')
      ? null
      : `${key} must be a string or null, got ${JSON.stringify(value)}`;
  }
  return `${key} is not a settable chat setting (settable: ${CHAT_SETTING_KEYS.join(', ')})`;
}

/**
 * Apply a validated change to the LIVE session.
 *
 * `chat_backend` goes through `setBackend`, which sets the DEFAULT for new chats only
 * (an in-chat harness pick never writes it since chat UX plan E, 2026-10-29). A live
 * chat's lane is its record's `backend`, read once at construction, so no file write
 * moves a live session.
 *
 * @param {object} deps.manager the chat socket's settings adapter (routes/realtime/chat.js), required
 */
export async function applyChatSetting(projectRoot, key, value, deps = {}) {
  const problem = validateChatSetting(key, value);
  if (problem) throw new Error(problem);
  // The chat socket's adapter (routes/realtime/chat.js#chatSettingsManager): settings
  // reach every open main chat through it. Required -- there is no global session.
  const manager = deps.manager;
  if (!manager) throw new Error('applyChatSetting needs deps.manager (the chat socket\'s settings adapter)');
  if (key === 'chat_backend') return manager.setBackend(projectRoot, value);
  if (key === 'chat_claude_model') return manager.setClaudeModel(projectRoot, value);

  // The PI lane's model goes through `reloadModel` -- the same function the chat
  // model picker and the `reload_model` WS verb use (chat-selection.js:7). It
  // resolves `chat_model_override -> default_model`, VALIDATES the spec against the
  // model registry, persists via _persistChatModelOverride and applies to the live
  // session. A settings PUT would not: the client deliberately excludes this key from
  // that payload (settings-payload.ts, pinned by its own test) precisely because the
  // picker owns it.
  //
  // It reports refusal by RETURNING `{changed:false, error}` rather than throwing --
  // for an unknown model, a missing session, or a turn in flight -- so that has to be
  // turned into a throw here, or a rejected change would reach the agent as applied.
  //
  // ONLY WHEN THERE IS AN ERROR. A bare `{changed:false}` is a SUCCESS: reloadModel
  // persists the override before its unchanged early-return (agent-chat.js:453-455,
  // deliberately, with its own comment) and returns that when the live session already
  // runs the model asked for. Treating every changed:false as failure returned a 500
  // for a change that HAD been written -- observed live on 2026-08-03, and the exact
  // mirror of the false-success this module exists to prevent.
  const outcome = await manager.reloadModel(value);
  if (outcome && outcome.changed === false && outcome.error) {
    throw new Error(outcome.error);
  }
  return outcome;
}
