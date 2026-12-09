/**
 * vision-reader.js -- the stage that READS a screen frame and answers in text.
 *
 * Live Assist's reasoning model need not be able to see: this machine's default,
 * `zen_bridge/big-pickle`, is declared `input: ["text"]`. So frames go to a
 * separately configured harness and model (see vision-config.js), and what
 * reaches the reasoning session is prose.
 *
 * THE COST OF THE SPLIT, so nobody has to rediscover it: the reasoning model
 * reasons over a DESCRIPTION, not over the screen. Whatever this stage fails to
 * write down is unrecoverable downstream, and whatever it invents -- the
 * documented VLM failure modes are plausible-but-wrong text, dropped table
 * cells and bad reading order -- becomes ground truth that nothing can check. A
 * single vision-capable reasoning model is strictly better at the task. This
 * exists so a text-only reasoning model can be kept anyway.
 *
 * Two mitigations are structural rather than optional:
 *   1. The reader is given the QUESTION and asked what bears on it. "Describe
 *      this screen" produces prose nobody can use.
 *   2. Its answer is returned verbatim for the caller to persist, so a wrong
 *      card can be blamed on the reader or on the reasoner.
 *
 * READ-ONLY BY CONSTRUCTION, both harnesses. A pass that looks at someone
 * else's screen must not be able to act on what it sees -- the lesson written
 * into capture-agent.js after an organizer with tools wrote into the user's own
 * files out of a meeting it was asked to summarize.
 */
import { bootstrapAgentSession } from './agent-bootstrap.js';
import { createClaudeBackend } from './backends/claude-backend.js';
import { neutralCwd } from './neutral-cwd.js';
import { VISION_HARNESSES } from './vision-config.js';

/**
 * Long enough for a LOCAL model on a loaded consumer GPU, which is the case
 * that decides this number: measured on a 1080 Ti under load, Ornith 9B took
 * 139.8s and Qwen3-VL-8B 315.7s on the same screen, where a hosted claude read
 * took 13.0s. The old 60s default was a hosted-model number and killed every
 * local read.
 *
 * Still meant to lose to `live_assist_chunk_timeout_ms` (default 300s), because
 * a reader that eats the whole budget takes the reasoning turn with it.
 */
const DEFAULT_TIMEOUT_MS = 180000;

/**
 * The instruction the reader works from. Exported so it can be read and tuned
 * without reading the module, and asserted on in tests.
 *
 * @param {{question: string, frameCount: number, priorDescription?: string|null}} p
 * @returns {string}
 */
export function buildVisionPrompt({ question, frameCount, priorDescription = null }) {
  const plural = frameCount === 1 ? 'screenshot' : `${frameCount} screenshots, oldest first,`;
  const prior = priorDescription
    ? `\nEarlier you described this screen as:\n"""\n${priorDescription}\n"""\nSay what is different now, and do not repeat what still holds.\n`
    : '';
  return `You are looking at ${plural} from a person's screen. They just said:

"""
${question}
"""

Report ONLY what is on the screen that bears on what they said. Someone who
cannot see the screen will act on your answer alone, so:

- Quote on-screen text VERBATIM when it matters -- error messages, code, values,
  labels, headings. Do not paraphrase them.
- Say where things are only when position is what makes them findable.
- If the answer to their question is not visible, say exactly that. Do not guess
  at what an off-screen part might contain.
- Do not advise, teach or solve. Another model does that with your answer.
- If nothing on screen relates to what they said, reply with one line saying so.
${prior}`;
}

/**
 * @param {string} projectRoot
 * @param {{harness: string, model: string|null}} config from resolveVisionConfig
 * @param {object} [deps] injection seams for tests
 * @returns {{describe: (p: {frames: any[], question: string, priorDescription?: string|null}) => Promise<string>,
 *            dispose: () => Promise<void>}}
 */
export function createVisionReader(projectRoot, config, deps = {}) {
  const { harness, model = null } = config || {};
  if (!VISION_HARNESSES.includes(harness)) {
    throw new Error(
      `createVisionReader: unknown harness "${harness}"; use ${VISION_HARNESSES.map((h) => `"${h}"`).join(' or ')}`,
    );
  }
  const {
    _bootstrapAgentSession = bootstrapAgentSession,
    _makeClaude = createClaudeBackend,
    // The CONFIG wins over the default, because a local model is legitimately
    // slower than a hosted one: Qwen3-VL-8B on this box measured 51s and 315s
    // where a claude-code read took 13s. `deps.timeoutMs` still overrides both,
    // for tests. The upper bound is enforced where it is written, in
    // vision-config's validator, not here.
    timeoutMs = config?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  } = deps;

  /**
   * Reject rather than hang -- AND KILL THE WORK.
   *
   * Racing a timer against a promise only frees the caller; the loser runs on.
   * That is not academic here: an abandoned claude child keeps running and keeps
   * billing the subscription, and at the 20s proactive floor the next trigger
   * starts another read on top of it. This repo has shipped the same shape
   * before, when interrupting a TTS answer abandoned only the stream while the
   * worker synthesised the whole thing anyway, and one orphan starved every
   * answer behind it.
   *
   * `cancel` is therefore not optional decoration: it is what makes the timeout
   * mean anything.
   */
  function withTimeout(promise, label, cancel) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { cancel(); } catch (err) {
          console.warn(`[LiveAssist vision] cancelling a timed-out read failed: ${err.message}`);
        }
        reject(new Error(`${label} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      promise.then(
        (v) => { clearTimeout(timer); resolve(v); },
        (e) => { clearTimeout(timer); reject(e); },
      );
    });
  }

  /**
   * ONE SESSION PER CALL, both harnesses. Continuity that is actually wanted is
   * carried explicitly through `priorDescription`; a reader that keeps its
   * session keeps every frame it has ever been shown, which grows the context,
   * re-bills it on every turn, and drifts once compaction starts.
   */
  async function describePi(prompt, frames, onCancel) {
    const { session } = await _bootstrapAgentSession(projectRoot, {
      sessionMode: 'create',
      logPrefix: '[LiveAssist vision]',
      tools: [],            // no coding tools
      sharedTools: false,   // and no memory/task writers either
      modelSpec: model,
    });
    let deltas = '';
    let finished = null;
    const unsubscribe = session.subscribe((event) => {
      if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta') {
        const ame = event.assistantMessageEvent;
        deltas += (ame.textDelta || ame.delta || '');
      } else if (event.type === 'turn_end' && event.message) {
        // Last one wins: the SDK auto-retries a failed turn and emits turn_end
        // per attempt.
        finished = event.message;
      }
    });
    // Safe to run twice, because it runs on the normal path AND on a timeout and
    // the two can overlap: unsubscribing again is a no-op, and both calls below
    // tolerate a session that has already finished or gone. `abort` cancels the
    // in-flight model request; `dispose` lets the session go, matching
    // council-verdict.js's one-shot pattern.
    const release = () => {
      unsubscribe();
      try { session.abort?.(); } catch { /* already finished */ }
      try { session.dispose?.(); } catch { /* already gone */ }
    };
    onCancel(release);

    try {
      await session.prompt(prompt, frames.length ? { images: frames } : {});
    } finally {
      release();
    }

    // A PROVIDER ERROR MUST NAME ITSELF. Observed live 2026-08-04: pointing this
    // at zen_bridge/mimo-v2.5-free produced no text, and reporting only "empty
    // description" sent the next debugger after the image pipeline. The actual
    // cause was right here -- stopReason 'error' carrying "Upstream HTTP 429:
    // FreeUsageLimitError", after the SDK had already retried three times.
    if (finished?.stopReason === 'error') {
      throw new Error(`vision read (pi) failed: ${finished.errorMessage || 'provider reported an error'}`);
    }

    // The finished message is authoritative; the deltas are a streaming
    // convenience that a non-streaming provider never emits at all.
    const fromMessage = (finished?.content || [])
      .filter((b) => b && b.type === 'text')
      .map((b) => b.text || '')
      .join('');
    return fromMessage || deltas;
  }

  async function describeClaude(prompt, frames, onCancel) {
    const backend = _makeClaude({
      // Not the project: the CLI auto-loads CLAUDE.md from its cwd and a
      // describer should not inherit the project's operating rules.
      cwd: neutralCwd('vision'),
      projectRoot,
      model,
      restrictTools: 'none',
      // Belt AND braces, and they do different jobs: building a fresh backend
      // per call is what stops in-memory history accruing, while `stateless`
      // is what stops the CLI writing this person's screen to
      // ~/.claude/projects/ as base64. Neither substitutes for the other.
      stateless: true,
    });
    let text = '';
    let settle;
    const done = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    const unsubscribe = backend.subscribe((event) => {
      if (event.type === 'text_delta') text += (event.delta || '');
      else if (event.type === 'turn_end') settle.resolve(event.text || text);
      else if (event.type === 'error') settle.reject(new Error(event.error || 'vision read failed'));
    });
    // Idempotent, and registered BEFORE the prompt: dispose() kills the child,
    // which is the only thing that stops an abandoned read from running on.
    let released = false;
    const release = async () => {
      if (released) return;
      released = true;
      unsubscribe();
      await backend.dispose();
    };
    onCancel(release);

    try {
      await backend.prompt({ text: prompt, images: frames });
      return await done;
    } finally {
      await release();
    }
  }

  return {
    async describe({ frames, question, priorDescription = null }) {
      // A caller with no frames wanted no vision stage; reading nothing and
      // returning prose about it is worse than saying so.
      if (!Array.isArray(frames) || frames.length === 0) {
        throw new Error('createVisionReader.describe: at least one frame is required');
      }
      const prompt = buildVisionPrompt({ question, frameCount: frames.length, priorDescription });
      const run = harness === 'claude-code' ? describeClaude : describePi;
      // The runner hands back its own teardown as soon as it has something to
      // tear down, so a timeout can reach work that has already started.
      let cancel = () => {};
      const text = await withTimeout(
        run(prompt, frames, (fn) => { cancel = fn; }),
        `vision read (${harness})`,
        () => cancel(),
      );
      // An empty answer must NOT become an empty "## On screen" block: the
      // reasoning model would then answer confidently about a screen nobody
      // read, which is the exact failure this whole stage exists to prevent.
      if (!text || !text.trim()) {
        throw new Error(`vision read (${harness}) returned an empty description`);
      }
      return text.trim();
    },

    // Nothing is held between calls, so there is nothing to tear down. Present
    // because callers own a reader for the life of a session and should not
    // have to know that.
    async dispose() {},
  };
}
