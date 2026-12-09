/**
 * screen-attach.js -- the ONE decision about how attached images reach a model,
 * shared by every chat surface.
 *
 * Three surfaces accept images and each answered this differently:
 *
 *   - `routes/realtime/chat.js` guarded on the BACKEND NAME, skipping the check
 *     entirely for claude-code and passing silently whenever the model spec
 *     failed to resolve.
 *   - `lib/live-assist-session.js#_readScreen` had the full decision, keyed on
 *     the resolved model, including a vision stage.
 *   - `lib/workspace-agent-manager.js#prompt` had NO GUARD AT ALL. It forwarded
 *     `images` straight to `entry.backend.prompt`, and `pi-backend.js` declares
 *     `capabilities: { images: true }` -- true of the TRANSPORT, and silent
 *     about the model at the other end. A text-only pi model therefore dropped
 *     every workspace image, and the agent answered as though the screen were
 *     blank.
 *
 * The refusal is a THROW. A returned error object is a value a caller can
 * forget to read, and forgetting it reproduces exactly the silent drop this
 * module exists to end.
 *
 * This module owns the WIRING (harnesses, readers, I/O). The pure decision
 * itself stays in `vision-config.js#planScreenAttachment`, which is exhaustively
 * tested without a model, a socket or a session.
 */
import { planScreenAttachment } from './vision-config.js';
import { createVisionReader } from './vision-reader.js';
import { resolveModelSpec } from '../../../core/model-catalog.js';

/**
 * Harnesses whose model is not in our registry but is always vision-capable.
 *
 * The Claude CLI picks its own model from the subscription, so a registry miss
 * there is a fact about OUR registry, not about the model's eyes. `chat.js`
 * carried its own copy of this assumption (`activeBackend !== 'claude-code'`);
 * this is now the only one, which is the point -- a second copy of a rule is
 * how the two copies start disagreeing.
 */
export const HARNESS_SEES_IMAGES = new Set(['claude-code']);

/**
 * The `## On screen` block a vision stage's prose is injected as.
 *
 * ONE definition, imported by Live Assist, the chat socket and the workspace
 * agent. Two hand-written copies is how one surface ends up telling the model
 * it is LOOKING at the screen while another says the screen was described to
 * it -- a distinction the model's answer depends on, and the reason the direct
 * path deliberately uses a different heading (`## Their screen`).
 *
 * Byte-identical to the string Live Assist shipped with, which its prompt tests
 * pin.
 *
 * @param {string|null|undefined} onScreen
 * @returns {string} the block, or '' when there is nothing to inject
 */
export function buildOnScreenBlock(onScreen) {
  if (!onScreen) return '';
  return `## On screen\n\nSomeone reading this person's screen right now reports:\n\n${onScreen}\n\n`;
}

/**
 * A refusal to send images to a model that cannot see them. A distinct type so
 * a caller can render it as a user-facing explanation rather than as a crash,
 * while an unhandled one still fails loudly instead of dropping the image.
 */
export class ScreenRefusedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ScreenRefusedError';
  }
}

/**
 * Decide how this turn's images reach the model, and -- when a vision stage is
 * configured -- actually read them.
 *
 * @param {object} p
 * @param {string} p.projectRoot
 * @param {Array<{type:string,data:string,mimeType:string}>|null|undefined} p.images
 * @param {string} [p.question] the user's text, given to the reader as the thing to look for
 * @param {string} p.harness the surface's active backend name ('pi' | 'claude-code')
 * @param {string|null} p.reasoningModelSpec the spec the surface's session will actually use
 * @param {{harness:string, model:string|null}|null} [p.vision] a resolved vision stage
 * @param {'live-assist'|'chat'|'workspace'} [p.surface] which screen the user is on, for the refusal wording
 * @param {string|null} [p.priorDescription] what the reader said last time, so it can report CHANGE
 * @param {(spec:string)=>any} [p.resolveModel] injectable registry lookup
 * @param {(root:string, vision:object)=>any} [p.createReader] injectable reader factory
 * @returns {Promise<{mode:'none'|'direct'|'vision', onScreen: string|null, images: Array<any>}>}
 * @throws {ScreenRefusedError} when the images would otherwise be silently dropped
 */
export async function planAndReadScreen({
  projectRoot,
  images,
  question = '',
  harness,
  reasoningModelSpec,
  vision = null,
  surface = 'live-assist',
  priorDescription = null,
  resolveModel = resolveModelSpec,
  createReader = createVisionReader,
}) {
  const frames = Array.isArray(images) ? images : [];

  // Short-circuit BEFORE any lookup. Most turns carry no image at all, and a
  // blind model must keep working normally for every one of them -- resolving
  // (or refusing) here would break ordinary text chat on a text-only model.
  if (frames.length === 0) return { mode: 'none', onScreen: null, images: [] };

  // A harness whose model we cannot look up but know can see. Checked before
  // the registry so a claude-code turn never depends on a registry entry that
  // has no reason to exist. A configured vision stage still wins below.
  const harnessSees = HARNESS_SEES_IMAGES.has(harness);

  const plan = planScreenAttachment({
    frames,
    vision,
    // `planScreenAttachment` asks one question of the model: does its `input`
    // list include 'image'. For a harness we already know can see, answering it
    // with the truth is simpler than teaching the pure function about harnesses.
    reasoningModel: harnessSees
      ? { input: ['text', 'image'] }
      : (reasoningModelSpec ? resolveModel(reasoningModelSpec) : null),
    reasoningModelSpec,
    // Which screen the user is actually looking at, so the refusal does not
    // send a workspace user to a Live Assist setting.
    surface,
  });

  if (plan.mode === 'refuse') throw new ScreenRefusedError(plan.error);
  if (plan.mode === 'direct') return { mode: 'direct', onScreen: null, images: frames };

  // Vision stage: the frames are read by their own harness and model, and the
  // reasoning session receives PROSE. The pixels are deliberately NOT also
  // attached -- the whole reason a vision stage is configured is that the
  // reasoner is blind.
  const reader = createReader(projectRoot, vision);
  try {
    const onScreen = await reader.describe({ frames, question, priorDescription });
    return { mode: 'vision', onScreen, images: [] };
  } finally {
    // A reader holds a live agent session or a spawned CLI child. Leaking one
    // per failed turn is how a long session ends up with a fleet of orphans.
    await reader.dispose();
  }
}
