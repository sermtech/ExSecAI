/**
 * vision-config.js -- which harness and model READ a screen frame, on EVERY
 * surface that has one (Live Assist, chat, the workspace agent), resolved
 * independently of the model that then reasons about it.
 *
 * The split exists because a reasoning model need not be able to see. This
 * machine's default, `zen_bridge/big-pickle`, is declared `input: ["text"]`, so
 * attaching an image to it does nothing observable -- the SDK strips it and the
 * agent answers as though the screen were blank. A vision stage reads the frame
 * and hands the reasoning session TEXT.
 *
 * Cascade, highest first: the session's own config, then
 * `advanced-settings.json#screen_vision`, then the legacy
 * `#live_assist_vision`, then off. `null` at any level
 * means inherit and a literal value is a pin -- the same convention the council
 * and workspace-agent cascades use.
 *
 * THE HARNESS IS THE ON SWITCH, not the model. A model with no harness cannot be
 * routed anywhere, and a claude-code reader legitimately runs with a null model
 * (the subscription default), so "is a vision stage configured" can only be a
 * question about the harness.
 *
 * Pure: no I/O, no SDK, no process. Everything here is a decision about two
 * strings, which is why it can be exhaustively tested.
 */
import { CHAT_BACKENDS } from './chat-backends.js';

/**
 * The legal harnesses, imported rather than re-listed. A second copy of this
 * list is how the 2026-08-02 incident happened: a `chat_backend` of 'claude'
 * persisted through one validator and was silently coerced by the live lane.
 */
export const VISION_HARNESSES = CHAT_BACKENDS;

/**
 * Bounds on a vision read. Generous ON PURPOSE: a local model on a loaded
 * consumer GPU takes MINUTES. Measured on a 1080 Ti under load, same screen --
 * Ornith 9B 139.8s, Qwen3-VL-8B 315.7s, against 13.0s for a hosted claude read.
 * A ceiling tuned for hosted models makes the local path unusable by
 * construction, so the operator owns this number and the bound only catches
 * typos. Five seconds is the floor because nothing real answers faster.
 *
 * IT MUST STILL FIT INSIDE `live_assist_chunk_timeout_ms`, which bounds the
 * read AND the reasoning turn it feeds. That relationship cannot be validated
 * here -- a settings PUT may carry either field alone -- so it is checked where
 * both are known, at the point of use, and warned about rather than thrown.
 */
export const MIN_VISION_TIMEOUT_MS = 5000;
export const MAX_VISION_TIMEOUT_MS = 900000;   // 15 minutes

/**
 * Blank is not a value. `??` does not treat `''` as nullish, so an empty string
 * would win its tier and then fail every truthiness check downstream -- the
 * council cascade shipped exactly that bug, where an empty seat model beat the
 * council tier and the dashboard named a model the run did not use. Trim first,
 * and let only a real string through.
 * @param {unknown} v
 * @returns {string|null}
 */
function str(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t === '' ? null : t;
}

/**
 * Coerce any stored/submitted shape into `{harness, model}` with null meaning
 * inherit. Never throws: validation is a separate question from normalisation,
 * so a caller can normalise first and report on the result.
 * @param {any} raw
 * @returns {{harness: string|null, model: string|null}}
 */
export function normalizeVisionConfig(raw) {
  if (!raw || typeof raw !== 'object') return { harness: null, model: null, timeoutMs: null };
  return {
    harness: str(raw.harness),
    model: str(raw.model),
    timeoutMs: typeof raw.timeoutMs === 'number' ? raw.timeoutMs : null,
  };
}

/**
 * The one wording for an unknown harness, shared by the validator (which
 * RETURNS it) and the resolver (which THROWS it). Two hand-written copies of a
 * message that enumerates the legal values is how one copy ends up advertising
 * a harness the other rejects.
 * @param {string} label how to name the offending field to the reader
 * @param {string} harness the value that was not recognised
 */
function unknownHarnessMessage(label, harness) {
  const legal = VISION_HARNESSES.map((h) => `"${h}"`).join(' or ');
  return `${label} "${harness}" is not a known harness; use ${legal}`;
}

/**
 * Validate a submitted vision config.
 * @param {any} raw
 * @returns {string|null} an error message naming the offending value, or null
 */
export function validateVisionConfig(raw, field = 'live_assist_vision') {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return `${field} must be an object with { harness, model }`;
  }
  // Message derived from the key, so a field can never be checked under one
  // name and reported under another.
  for (const key of ['harness', 'model']) {
    const v = raw[key];
    if (v !== undefined && v !== null && typeof v !== 'string') {
      return `${field}.${key} must be a string or null`;
    }
  }
  if (raw.timeoutMs !== undefined && raw.timeoutMs !== null) {
    const t = raw.timeoutMs;
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      return `${field}.timeoutMs must be a number of milliseconds`;
    }
    if (t < MIN_VISION_TIMEOUT_MS || t > MAX_VISION_TIMEOUT_MS) {
      return `${field}.timeoutMs must be between ${MIN_VISION_TIMEOUT_MS} and ${MAX_VISION_TIMEOUT_MS} ms ` +
        '(the chunk queue allows 90s for the read AND the reasoning turn it feeds)';
    }
  }
  const { harness } = normalizeVisionConfig(raw);
  if (harness !== null && !VISION_HARNESSES.includes(harness)) {
    return unknownHarnessMessage(`${field}.harness`, harness);
  }
  return null;
}

/**
 * Resolve the vision stage for one screen-reading surface. Live Assist passes
 * its session's own config; chat and the workspace agent pass `{}` and take
 * whatever the settings tiers say.
 *
 * @param {{vision?: any}} sessionConfig the session's own config
 * @param {{screen_vision?: any, live_assist_vision?: any}} settings advanced-settings.json
 * @returns {{harness: string, model: string|null}|null} null = no vision stage;
 *   the caller then attaches frames directly if its reasoning model can see, or
 *   refuses if it cannot.
 * @throws if a harness is configured but unknown -- returning null there would
 *   be indistinguishable from "not configured", so the user would get a
 *   reasoning-only answer with no sign that their setting was thrown away.
 */
export function resolveVisionConfig(sessionConfig = {}, settings = {}) {
  const session = normalizeVisionConfig(sessionConfig?.vision);
  // `screen_vision` is the every-surface key; `live_assist_vision` is the one
  // Live Assist shipped with and is honoured FOREVER, because it is on disk in
  // real data roots and silently ignoring it would turn a configured vision
  // stage into no vision stage with nothing said.
  const screen = normalizeVisionConfig(settings?.screen_vision);
  const legacy = normalizeVisionConfig(settings?.live_assist_vision);

  // Field by field, because "null means inherit" is a per-field promise: pinning
  // only the harness must keep the model from the tier below. The known cost of
  // that convention is that pinning ONLY a harness can pair it with a model
  // belonging to the other harness -- true of the session tier since it shipped,
  // and kept here rather than having two inheritance rules in one cascade.
  const harness = session.harness ?? screen.harness ?? legacy.harness;
  const model = session.model ?? screen.model ?? legacy.model;
  const timeoutMs = session.timeoutMs ?? screen.timeoutMs ?? legacy.timeoutMs;

  if (harness === null) return null;
  if (!VISION_HARNESSES.includes(harness)) {
    throw new Error(unknownHarnessMessage('Live Assist vision harness', harness));
  }
  // undefined rather than null when unset, so the reader's own default applies
  // instead of being overridden with "no timeout".
  return { harness, model, timeoutMs: timeoutMs ?? undefined };
}

/**
 * How the refusal names itself on each surface.
 *
 * The message used to be hardcoded to Live Assist, which was correct while Live
 * Assist was the only surface with frames. Once `screen-attach.js` began serving
 * the chat and workspace surfaces too, that same text told a workspace user to
 * go and set `live_assist_vision` -- a setting that would not have affected
 * their turn at all. Prose that names the wrong screen is this repo's most
 * expensive recurring defect, so the surface is a parameter and the template is
 * written once.
 *
 * `fix` carries everything after the model name, because the surfaces differ in
 * whether a vision stage is even on offer.
 */
export const REFUSAL_SURFACES = {
  'live-assist': {
    label: 'Live Assist',
    fix: 'and no vision harness is configured, so the screen would be silently dropped. '
      + 'Set a vision harness and model in Settings (live_assist_vision), or choose a vision-capable model.',
  },
  chat: {
    label: 'chat',
    fix: 'so the image would be silently dropped. Switch to a vision-capable model and resend.',
  },
  workspace: {
    label: 'workspace agent',
    fix: 'so the image would be silently dropped. Switch this workspace agent to a vision-capable model and resend.',
  },
};

/**
 * Decide HOW a chunk's frames reach the model. One pure function, so all four
 * outcomes are checkable without a model, a socket or a session, and so nothing
 * else in the codebase has to know they exist.
 *
 * @param {object} p
 * @param {any[]} p.frames buffered frames for this turn
 * @param {{harness: string, model: string|null}|null} p.vision resolved vision stage
 * @param {{input?: string[]}|null} p.reasoningModel the resolved reasoning model, or
 *   null when it could not be looked up
 * @param {string} [p.reasoningModelSpec] its spec, for the error message
 * @returns {{mode:'none'} | {mode:'vision'} | {mode:'direct'} | {mode:'refuse', error:string}}
 */
export function planScreenAttachment({ frames, vision, reasoningModel, reasoningModelSpec, surface }) {
  if (!frames || frames.length === 0) return { mode: 'none' };

  // An explicit setting is a decision, not a hint: a configured vision stage
  // runs even when the reasoning model could have seen the frames itself.
  // Bypassing it on that basis would make the setting unobservable from outside.
  if (vision) return { mode: 'vision' };

  // No vision stage: the reasoning model has to be able to see for itself.
  // An unknown model counts as blind -- guessing "probably fine" reintroduces
  // exactly the silent failure this guard exists for.
  const canSee = Array.isArray(reasoningModel?.input) && reasoningModel.input.includes('image');
  if (canSee) return { mode: 'direct' };

  // An unknown surface key is a programming error, not a user's: falling back
  // silently would ship the wrong screen's advice, which is the failure this
  // table exists to prevent.
  const s = REFUSAL_SURFACES[surface ?? 'live-assist'];
  if (!s) throw new Error(`planScreenAttachment: unknown surface "${surface}"`);

  return {
    mode: 'refuse',
    error: `The ${s.label} model (${reasoningModelSpec || 'unknown'}) cannot see images, ${s.fix}`,
  };
}
