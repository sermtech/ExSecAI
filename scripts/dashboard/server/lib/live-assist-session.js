import fs from 'fs';
import path from 'path';
import { bootstrapAgentSession, getApiProvider, withDeadline, SESSION_INIT_DEADLINE_MS } from './agent-bootstrap.js';
import { disposeAgentSession } from '../../../core/pi-sdk-adapter.js';
import { readAdvancedSettings } from '../../../core/file-ops.js';
import { loadBootstrapContext, loadSkillDocs } from '../../../supervisor/bootstrap-context.js';
import { resolveVisionConfig } from './vision-config.js';
import { planAndReadScreen, buildOnScreenBlock } from './screen-attach.js';
import { resolveModelSpec } from '../../../core/model-catalog.js';
import { extractUiBlocks } from '../../../core/agent-activity.js';
import { toolOutputText } from './backends/pi-translate.js';
import { createShowUiTool } from './show-ui-tool.js';
import { resolveFast } from '../../../core/fast-mode.js';
import { richUiBlockOrEmpty } from '../../../core/rich-ui.js';

export const LIVE_ASSIST_NOOP = 'LIVE_ASSIST_NOOP';

/** Markdown decoration a model wraps a marker line in, e.g. `**TITLE: x**`. */
const MARKER_DECORATION = /^[\s>*_#]+|[\s*_]+$/g;

/**
 * Strip a leading think block. VERIFIED 2026-08-04 that `<think>` does NOT
 * reach `text_delta` on the openai-fixed path -- that extension filters it, so
 * the streaming NOOP gate in processChunk needs no equivalent. Kept here
 * because the parser is shared across providers and reasoning models are the
 * norm now.
 */
function stripThink(text) {
  return text.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, '');
}

/**
 * Blank out fenced code blocks so a marker QUOTED FROM THE SCREEN cannot rename
 * the card describing it. Replaced with spaces of the same length, so every
 * offset still lines up with the unmasked text.
 */
function maskFences(text) {
  return text.replace(/```[\s\S]*?```/g, (m) => ' '.repeat(m.length));
}

/** Find a `MARKER:` line in the masked text, tolerating decoration around it. */
function findMarker(masked, marker) {
  const m = masked.match(new RegExp(`^[\\s>*_#]*${marker}:[ \\t]*(.*)$`, 'm'));
  return m ? { start: m.index, lineEnd: m.index + m[0].length, first: m[1] } : null;
}

/**
 * Parse a Live Assist agent response.
 *
 * TOLERANT ON PURPOSE, from a live failure on 2026-08-04: the configured local
 * model emitted `**TITLE: ...**` as markdown inside the body, the anchored
 * `^TITLE:` regex missed it, and a good answer was stored as `Untitled` with an
 * empty summary. The same model had followed the format on the previous run, so
 * the prompt alone cannot be trusted to fix it.
 *
 * What it will NOT do, because each would be worse than an Untitled card:
 *  - match lowercase `title:`, which would promote ordinary prose to metadata;
 *  - read markers out of fenced code, which is where a quoted SCREEN lives;
 *  - loosen NOOP. A response is a NOOP only if it BEGINS with the token once
 *    think and decoration are removed, so a card that merely mentions it stays
 *    a card and a NOOP that explains itself stays a NOOP;
 *  - invent a title from the first line when there are no markers at all. That
 *    fabricates metadata and hides the format failure instead of showing it.
 *
 * @param {string} text
 * @returns {{noop: true} | {noop: false, title: string, summary: string, content: string}}
 */
export function parseCardResponse(text) {
  const trimmed = stripThink(String(text ?? '')).trim();
  // Decoration first, so `**LIVE_ASSIST_NOOP**` is still a NOOP.
  if (trimmed.replace(MARKER_DECORATION, '').startsWith(LIVE_ASSIST_NOOP)) {
    return { noop: true };
  }

  // Search the masked copy, slice values out of the real one at the same
  // offsets, so anything inside a fence survives intact in the output.
  const masked = maskFences(trimmed);
  const title = findMarker(masked, 'TITLE');
  const summary = findMarker(masked, 'SUMMARY');
  const content = findMarker(masked, 'CONTENT');
  const clean = (v) => v.replace(MARKER_DECORATION, '').trim();

  // The summary runs from its own marker to whichever marker comes next.
  let summaryText = '';
  if (summary) {
    const end = content && content.start > summary.start ? content.start : undefined;
    summaryText = clean(
      trimmed.slice(summary.start, end).replace(/^[\s>*_#]*SUMMARY:[ \t]*/, ''),
    );
  }

  return {
    noop: false,
    title: title ? (clean(title.first) || 'Untitled') : 'Untitled',
    summary: summaryText,
    content: content ? trimmed.slice(content.lineEnd).trim() : trimmed,
  };
}

/**
 * Manages a single Live Assist session: Pi SDK agent, transcript/card storage, auto-save.
 * Sessions contain versioned "runs" - each run has its own transcript/cards/stats.
 */
export class LiveAssistSession {
  /**
   * @param {string} projectRoot
   * @param {object} config - { agentName, agentDescription, skills, sessionMode, transcriptionModel }
   * @param {object|null} resumeData - existing session data when resuming
   */
  constructor(projectRoot, config, resumeData = null, opts = {}) {
    this.projectRoot = projectRoot;
    // Injection seams for tests (default to the real bootstrap, dispose and deadline).
    this._bootstrap = opts.bootstrap ?? bootstrapAgentSession;
    this._disposeSession = opts.disposeSession ?? disposeAgentSession;
    this._initDeadlineMs = opts.initDeadlineMs ?? SESSION_INIT_DEADLINE_MS;
    // Bumped whenever the cached init is dropped (fresh run, fresh-mode chunk): an
    // init from an older generation must not adopt the session it produces.
    this._initGen = 0;
    this.config = config;
    this.agentSession = null;
    this.initPromise = null;
    this.chunkQueue = [];
    this.isProcessingQueue = false;
    this.rollingContext = '';

    if (resumeData) {
      // Resuming an existing session
      this.id = resumeData.id;
      this.label = resumeData.label;
      this.createdAt = resumeData.createdAt;
      this.endedAt = null;
      this.status = 'active';
      this.runs = resumeData.runs;
      this.currentRunId = resumeData.currentRunId;
      this.fileName = resumeData.fileName;
      this.filePath = path.join(projectRoot, 'LIVE-ASSIST-SESSIONS', this.fileName);
    } else {
      // New session
      this.id = 'session-' + Date.now();
      this.label = config.sessionLabel || config.agentName || 'Untitled Session';
      this.createdAt = new Date().toISOString();
      this.endedAt = null;
      this.status = 'active';

      const runId = 'run-' + Date.now();
      this.runs = [{
        runId,
        startedAt: this.createdAt,
        endedAt: null,
        status: 'active',
        transcript: [],
        cards: [],
        stats: { duration: 0, totalChunks: 0, totalCards: 0, tokensUsed: 0 },
      }];
      this.currentRunId = runId;

      // Build session file path
      const sessionsDir = path.join(projectRoot, 'LIVE-ASSIST-SESSIONS');
      fs.mkdirSync(sessionsDir, { recursive: true });
      const now = new Date();
      const datePart = now.toISOString().slice(0, 10);
      const timePart = now.toTimeString().slice(0, 8).replace(/:/g, '-');
      const safeName = (config.agentName || 'custom').replace(/[^a-z0-9-]/gi, '-');
      this.fileName = `${datePart}_${timePart}_${safeName}.json`;
      this.filePath = path.join(sessionsDir, this.fileName);
    }

    // Save initial session file
    this._save();
  }

  /** Get the current active run. */
  getCurrentRun() {
    return this.runs.find(r => r.runId === this.currentRunId) || this.runs[this.runs.length - 1];
  }

  /** Initialize the Pi SDK agent session. */
  async _initAgent() {
    if (this.agentSession) return this.agentSession;
    if (this.initPromise) return this.initPromise;

    const gen = this._initGen;
    const disposeQuietly = (session) => Promise.resolve(this._disposeSession(session)).catch((err) => {
      console.warn('[LiveAssist] dispose of an abandoned session failed:', err.message);
    });
    // Assemble system prompt extras here so fresh-mode re-init
    // picks up any config changes made via PausedConfigEditor.
    const agentRole = this.config.agentDescription || '';
    const skillDocs = loadSkillDocs(this.config.skills || [], this.projectRoot);
    // Fast mode is read once here, as agent-bootstrap reads it for this session: in fast
    // mode the agent gets no show_ui at all, otherwise the tool plus the Rich UI block.
    const fast = resolveFast(readAdvancedSettings(this.projectRoot).fast_mode_enabled, undefined);
    const richUiBlock = richUiBlockOrEmpty({ fast, canRender: true });

    const boot = this._bootstrap(this.projectRoot, {
      sessionMode: 'create',
      logPrefix: '[LiveAssist]',
      modelSpec: this.config.model || null,
      // A block the agent shows lands on that turn's card (processChunk).
      customTools: fast ? [] : [createShowUiTool()],
      loaderOptions: {
        appendSystemPromptOverride: (base) => {
          const settings = readAdvancedSettings(this.projectRoot);
          const profile = settings.context_defaults?.live_assist || 'light';
          const bootstrap = loadBootstrapContext(profile, this.projectRoot);
          const extra = [];
          if (bootstrap) extra.push(bootstrap);
          if (agentRole) extra.push(`\nAgent Role:\n${agentRole}`);
          if (skillDocs) extra.push(`\nSkills Reference:\n${skillDocs}`);
          if (richUiBlock) extra.push(richUiBlock);
          return extra.length > 0 ? [...base, extra.join('\n')] : base;
        },
      },
    });

    // Raced against a deadline and never adopted inside the race: a hung
    // bootstrap must not stay cached across chunks (see agent-chat.js
    // getOrCreateSession, the 2026-09-29 incident), and a session that arrives
    // late or after a reset is disposed, not adopted.
    const init = withDeadline(
      boot, this._initDeadlineMs,
      `live assist session did not start within ${this._initDeadlineMs / 1000}s`,
      { onLate: ({ session }) => { disposeQuietly(session); } },
    ).then(async ({ session }) => {
      if (gen !== this._initGen) {
        await disposeQuietly(session);
        throw new Error('live assist session start was cancelled by a reset');
      }
      this.agentSession = session;
      return session;
    }).catch((err) => {
      if (this.initPromise === init) this.initPromise = null;
      throw err;
    });
    this.initPromise = init;
    return this.initPromise;
  }

  /**
   * Initialize agent with full prior context from previous runs (for 'full' resume mode).
   */
  async _initAgentWithHistory() {
    const session = await this._initAgent();
    // Build a context summary from all previous runs
    const contextParts = [];
    for (const run of this.runs) {
      if (run.runId === this.currentRunId) break;
      for (const chunk of run.transcript) {
        contextParts.push(`[Transcript] ${chunk.text}`);
        for (const cardId of chunk.linkedCards) {
          const card = run.cards.find(c => c.cardId === cardId);
          if (card) {
            contextParts.push(`[Response] ${card.title}: ${card.summary}`);
          }
        }
      }
    }
    if (contextParts.length > 0) {
      const contextPrompt = `You are resuming a live assist session. Here is the full conversation history from previous runs:\n\n${contextParts.join('\n')}\n\nContinue assisting based on this context.`;
      await session.prompt(contextPrompt);
    }
    return session;
  }

  /**
   * Build a summary of prior runs for 'fresh' resume mode.
   */
  _buildResumeContextSummary() {
    const parts = [];
    for (const run of this.runs) {
      if (run.runId === this.currentRunId) break;
      const cardTitles = run.cards.map(c => c.title).join(', ');
      if (cardTitles) {
        parts.push(`Run ${run.runId}: ${run.transcript.length} chunks, actions: ${cardTitles}`);
      }
    }
    return parts.length > 0 ? parts.join('\n') : '';
  }

  /**
   * Turn this turn's frames into something the reasoning session can use.
   *
   * Returns `{ onScreen, images }`: at most one is ever populated. `onScreen` is
   * prose from the vision stage, for a reasoning model that cannot see;
   * `images` is the frames themselves, for one that can.
   *
   * A refusal THROWS. The alternative is the failure this whole stage exists to
   * prevent -- the SDK strips images a model cannot accept, and the agent then
   * answers confidently about a screen nobody looked at.
   */
  async _readScreen(chunkText, frames) {
    const settings = readAdvancedSettings(this.projectRoot);
    const vision = resolveVisionConfig(this.config, settings);
    const spec = this.config.model || settings.default_model || null;
    // Injectable because resolveModelSpec reads a module-global registry that
    // only exists once initModelCatalog has run at server boot. A caller that
    // has not booted one (a test, a script) would otherwise see every frame
    // refused as "model cannot see", which is safe but indistinguishable from a
    // genuinely blind model.
    const lookup = this._resolveModel || resolveModelSpec;

    // The decision, the reader and the refusal all live in screen-attach.js now,
    // shared with the chat and workspace composers. This surface keeps only what
    // is genuinely its own: the reasoning model it resolves, and `lastOnScreen`,
    // which lets the reader report what CHANGED rather than restating the whole
    // screen (it keeps no session of its own).
    const out = await planAndReadScreen({
      projectRoot: this.projectRoot,
      images: frames,
      question: chunkText,
      // Live Assist drives a raw Pi AgentSession, so the model lookup -- not a
      // harness exemption -- is what decides whether it can see.
      harness: 'pi',
      reasoningModelSpec: spec,
      vision,
      surface: 'live-assist',
      priorDescription: this.lastOnScreen || null,
      resolveModel: lookup,
    });

    if (out.mode === 'vision') this.lastOnScreen = out.onScreen;
    return { onScreen: out.onScreen, images: out.images };
  }

  /**
   * Build the agent prompt for a transcript chunk.
   * @param {string} chunkText
   * @param {string|null} onScreen prose from the vision stage, if one ran
   * @param {boolean} hasFrames true when frames attach DIRECTLY to this turn
   */
  _buildPrompt(chunkText, onScreen = null, hasFrames = false) {
    let contextPrefix = '';
    if (this.config.sessionMode === 'fresh' && this.rollingContext) {
      contextPrefix = `Previous context summary:\n${this.rollingContext}\n\n`;
    }

    // Include resume context summary if available
    const currentRun = this.getCurrentRun();
    if (currentRun.resumeContext && currentRun.resumeContext.mode === 'fresh' && currentRun.resumeContext.contextSummary) {
      contextPrefix = `Prior session context:\n${currentRun.resumeContext.contextSummary}\n\n${contextPrefix}`;
    }

    // The same shape the trigger system uses for its `## Trigger Event` block:
    // a named section the agent can rely on, ahead of the instructions.
    const screenBlock = onScreen
      // ONE definition, shared with the chat socket and the workspace agent.
      ? buildOnScreenBlock(onScreen)
      // Only when the pixels reach the model itself. It is a PER-TURN reminder
      // because a small local model weights the immediate turn far more than
      // system-prompt prose, and proactive mode fires turns with no question at
      // all -- where this ordering rule is the only thing holding the NOOP
      // discipline. Worded around ORDER, not prohibition: constraining it into
      // silence would be a worse failure than an over-eager answer.
      : hasFrames
        ? '## Their screen\n\nScreenshots of this person\'s screen are attached. You are seeing it '
          + 'yourself. Answer what was asked BEFORE adding anything else, and do not narrate the '
          + 'screen back to someone who is looking at it. If nothing was asked and the change is '
          + `ordinary -- typing, scrolling, reading -- answer ${LIVE_ASSIST_NOOP}.\n\n`
        : '';

    return `${contextPrefix}${screenBlock}A live conversation is being transcribed. You will receive transcript segments as they occur.
Evaluate each segment. If it contains something actionable based on your role and skills -- a question to answer, a fact to look up, an action to take, information to summarize -- then respond with your finding or action.

If the segment is NOT actionable (small talk, filler, off-topic), respond with exactly: ${LIVE_ASSIST_NOOP}

When you DO respond, structure your response as three BARE LINES -- no markdown,
no bold, no headings around them, and never the word TITLE inside your prose:
TITLE: {short one-line title}
SUMMARY: {2-3 line summary}
CONTENT:
{your full detailed response}

If a table, a chart or headline figures would help, you may also call show_ui
before answering; it is shown on the card. Still answer with the three lines above.

Transcript segment:
"${chunkText}"`;
  }

  /** Parse agent response into title, summary, content -- or detect NOOP. */
  _parseResponse(text) {
    return parseCardResponse(text);
  }

  /** Pause the current run. */
  pause() {
    const run = this.getCurrentRun();
    if (run) {
      run.status = 'paused';
      run.pausedAt = new Date().toISOString();
    }
    this.status = 'paused';
    this._save();
  }

  /** Unpause the current run. */
  unpause() {
    const run = this.getCurrentRun();
    if (run) {
      // Track paused duration
      if (run.pausedAt) {
        const pausedMs = Date.now() - new Date(run.pausedAt).getTime();
        run.stats.pausedDuration = (run.stats.pausedDuration || 0) + Math.floor(pausedMs / 1000);
        delete run.pausedAt;
      }
      run.status = 'active';
    }
    this.status = 'active';
    this._save();
  }

  /**
   * Update session config while paused (agent name/description, skills).
   * @param {object} updates - { agentName?, agentDescription?, skills? }
   * @returns {{ ok: boolean, error?: string }}
   */
  updateConfig(updates) {
    if (this.status !== 'paused') {
      return { ok: false, error: 'Config can only be changed while paused' };
    }
    if (updates.agentName !== undefined) this.config.agentName = updates.agentName;
    if (updates.agentDescription !== undefined) this.config.agentDescription = updates.agentDescription;
    if (updates.skills !== undefined) this.config.skills = updates.skills;
    if (updates.model !== undefined) this.config.model = updates.model;
    this._save();
    return { ok: true };
  }

  /**
   * Create a new run (cleanup/restart). Archives current run, creates fresh one.
   * @returns {string} new runId
   */
  createNewRun(resumeContext = null) {
    const currentRun = this.getCurrentRun();
    if (currentRun) {
      currentRun.endedAt = new Date().toISOString();
      currentRun.status = 'completed';
    }

    const runId = 'run-' + Date.now();
    const newRun = {
      runId,
      startedAt: new Date().toISOString(),
      endedAt: null,
      status: 'active',
      transcript: [],
      cards: [],
      stats: { duration: 0, totalChunks: 0, totalCards: 0, tokensUsed: 0 },
    };
    if (resumeContext) {
      newRun.resumeContext = resumeContext;
    }

    this.runs.push(newRun);
    this.currentRunId = runId;
    this.status = 'active';
    this.endedAt = null;

    // Reset agent for fresh start
    this.agentSession = null;
    this.initPromise = null;
    this._initGen++;
    this.rollingContext = '';

    this._save();
    return runId;
  }

  /**
   * Process a transcript chunk. Returns events via callback.
   * @param {string} chunkId
   * @param {string} text
   * @param {string} timestamp
   * @param {function} emit - (event) => void, sends WS messages
   * @param {Array<{type:'image', data:string, mimeType:string}>} [frames] the
   *   screen as it was when this chunk was SPOKEN -- the caller captures them at
   *   enqueue time, not here, because this runs off a serialized queue.
   */
  async processChunk(chunkId, text, timestamp, emit, frames = []) {
    const currentRun = this.getCurrentRun();
    if (!currentRun) {
      emit({ type: 'error', message: 'No active run' });
      return;
    }

    if (currentRun.status === 'paused') {
      emit({ type: 'error', message: 'Session is paused' });
      return;
    }

    // Store chunk
    const chunk = { chunkId, text, timestamp, linkedCards: [] };
    currentRun.transcript.push(chunk);
    currentRun.stats.totalChunks++;

    // Skip empty/whitespace-only chunks
    if (!text || !text.trim()) {
      emit({ type: 'chunk_noop', chunkId });
      this._save();
      return;
    }

    emit({ type: 'chunk_processing', chunkId });

    try {
      // For fresh mode, create a new session per chunk
      if (this.config.sessionMode === 'fresh') {
        this.agentSession = null;
        this.initPromise = null;
        this._initGen++;
      }

      const session = await this._initAgent();

      // Diagnostic: verify provider registry before prompting
      const modelApi = session.model?.api || 'undefined';
      const providerOk = !!getApiProvider(modelApi);
      if (!providerOk) {
        console.warn(`[LiveAssist] provider "${modelApi}" not found in global registry before prompt`);
      }

      // Read the screen BEFORE the prompt is built. A refusal throws here, is
      // caught below, and reaches the client as a visible error -- never as a
      // card written from the transcript alone while the frames were dropped.
      const { onScreen, images } = await this._readScreen(text, frames);
      const prompt = this._buildPrompt(text, onScreen, images.length > 0);

      // Collect the full response
      let fullText = '';
      const cardId = 'card-' + Date.now();
      let cardStarted = false;
      // show_ui blocks shown during this turn, in order, deduped by id; they go on its card.
      const ui = [];

      // Subscribe to streaming events for this prompt
      const unsubscribe = session.subscribe((event) => {
        if (event.type === 'tool_execution_end' && !event.isError) {
          for (const b of extractUiBlocks(toolOutputText(event.result?.content))) {
            if (!ui.some((x) => x.id === b.id)) ui.push(b);
          }
        }
        if (event.type === 'message_update' && event.assistantMessageEvent) {
          const ame = event.assistantMessageEvent;
          if (ame.type === 'text_delta') {
            const delta = ame.textDelta || ame.delta || '';
            if (delta) {
              fullText += delta;

              // Check if we've gotten past NOOP detection
              if (fullText.length > LIVE_ASSIST_NOOP.length + 5) {
                if (!fullText.trim().startsWith(LIVE_ASSIST_NOOP)) {
                  if (!cardStarted) {
                    cardStarted = true;
                    emit({ type: 'card_start', cardId, chunkId });
                    // Everything held back for the NOOP check, not just this
                    // delta: sending only the delta lost the card's first
                    // ~22 characters (LIBB-20).
                    emit({ type: 'card_delta', cardId, text: fullText });
                  } else {
                    emit({ type: 'card_delta', cardId, text: delta });
                  }
                }
              }
            }
          }
        }
      });

      // Guard: if the SDK session is still streaming from a prior prompt
      // (timing race), queue as a follow-up instead of throwing.
      // Same pattern as channel-router.js lines 258-262.
      const promptOpts = {};
      if (session.isStreaming) {
        promptOpts.streamingBehavior = 'followUp';
      }
      // Only ever populated on the 'direct' path: when a vision stage ran, the
      // screen is already in the prompt as prose and the frames stay here.
      if (images.length) promptOpts.images = images;
      await session.prompt(prompt, promptOpts);
      unsubscribe();

      // Parse the complete response
      const parsed = this._parseResponse(fullText);

      if (parsed.noop) {
        emit({ type: 'chunk_noop', chunkId });
      } else {
        // If we didn't stream card_start yet (short response), send it now
        if (!cardStarted) {
          emit({ type: 'card_start', cardId, chunkId });
          emit({ type: 'card_delta', cardId, text: parsed.content });
        }

        const card = {
          cardId,
          chunkId,
          title: parsed.title,
          summary: parsed.summary,
          fullContent: parsed.content,
          skillsUsed: [],
          timestamp: new Date().toISOString(),
          // What the vision stage actually reported, verbatim. Without it a
          // wrong card cannot be attributed: the reader and the reasoner fail
          // in different ways and need different fixes.
          onScreen: onScreen || undefined,
          // A NOOP turn above makes no card, so a block shown in one is dropped with it.
          ...(ui.length ? { ui } : {}),
        };

        currentRun.cards.push(card);
        chunk.linkedCards.push(cardId);
        currentRun.stats.totalCards++;

        // `content` is the parsed body: the streamed deltas are the raw response,
        // TITLE/SUMMARY/CONTENT markers included, so the client replaces them with it.
        emit({ type: 'card_end', cardId, title: parsed.title, summary: parsed.summary, content: parsed.content, ...(ui.length ? { ui } : {}) });

        // Update rolling context for fresh mode
        if (this.config.sessionMode === 'fresh') {
          this.rollingContext += `\nChunk: "${text.slice(0, 100)}..." -> Action: ${parsed.title}`;
          // Keep rolling context manageable
          if (this.rollingContext.length > 2000) {
            this.rollingContext = this.rollingContext.slice(-1500);
          }
        }
      }
    } catch (err) {
      console.error('[LiveAssist] Error processing chunk:', err.message);
      emit({ type: 'chunk_noop', chunkId });
      emit({ type: 'error', message: `Failed to process chunk: ${err.message}` });
    }

    this._save();
  }

  /** Stop the session. */
  async stop() {
    const currentRun = this.getCurrentRun();
    if (currentRun) {
      currentRun.endedAt = new Date().toISOString();
      currentRun.status = 'completed';
      if (currentRun.startedAt) {
        currentRun.stats.duration = Math.floor(
          (new Date(currentRun.endedAt).getTime() - new Date(currentRun.startedAt).getTime()) / 1000
        );
      }
    }

    this.status = 'stopped';
    this.endedAt = new Date().toISOString();
    this._save();
  }

  /**
   * Use the existing agent session to suggest a short title for this session.
   * Must be called BEFORE stop() nullifies session state.
   * @returns {Promise<string|null>} Suggested title (3-8 words) or null on failure.
   */
  async suggestTitle() {
    try {
      const session = this.agentSession;
      if (!session) return null;

      // Gather card titles and first/last chunks for context
      const currentRun = this.getCurrentRun();
      if (!currentRun) return null;

      const cardTitles = currentRun.cards.map(c => c.title).filter(Boolean);
      const chunks = currentRun.transcript;
      const firstChunk = chunks.length > 0 ? chunks[0].text.slice(0, 120) : '';
      const lastChunk = chunks.length > 1 ? chunks[chunks.length - 1].text.slice(0, 120) : '';

      if (cardTitles.length === 0 && !firstChunk) return null;

      const prompt = [
        'Generate a concise title (3-8 words) for this live assist session.',
        'Respond with ONLY the title text, nothing else.',
        '',
        cardTitles.length > 0 ? 'Action cards: ' + cardTitles.join(', ') : '',
        firstChunk ? 'First transcript: "' + firstChunk + '"' : '',
        lastChunk ? 'Last transcript: "' + lastChunk + '"' : '',
      ].filter(Boolean).join('\n');

      let titleText = '';
      const unsubscribe = session.subscribe((event) => {
        if (event.type === 'message_update' && event.assistantMessageEvent) {
          const ame = event.assistantMessageEvent;
          if (ame.type === 'text_delta') {
            titleText += (ame.textDelta || ame.delta || '');
          }
        }
      });

      const titlePromptOpts = {};
      if (session.isStreaming) {
        titlePromptOpts.streamingBehavior = 'followUp';
      }
      await session.prompt(prompt, titlePromptOpts);
      unsubscribe();

      const title = titleText.trim().replace(/^["']|["']$/g, '').trim();
      if (title && title.length > 0 && title.length < 100) {
        return title;
      }
      return null;
    } catch (err) {
      console.error('[LiveAssist] suggestTitle error:', err.message);
      return null;
    }
  }

  /** Get full session data for API responses. */
  getSessionData() {
    return {
      id: this.id,
      label: this.label,
      createdAt: this.createdAt,
      endedAt: this.endedAt,
      status: this.status,
      config: this.config,
      runs: this.runs,
      currentRunId: this.currentRunId,
    };
  }

  /** Get metadata-only view for session listing. */
  getSessionMeta() {
    const currentRun = this.getCurrentRun();
    const stats = currentRun ? currentRun.stats : { duration: 0, totalChunks: 0, totalCards: 0 };
    return {
      id: this.id,
      label: this.label,
      createdAt: this.createdAt,
      endedAt: this.endedAt,
      status: this.status,
      agentName: this.config.agentName,
      sessionMode: this.config.sessionMode,
      duration: stats.duration,
      totalChunks: stats.totalChunks,
      totalCards: stats.totalCards,
      totalRuns: this.runs.length,
      fileName: this.fileName,
    };
  }

  /** Persist session to disk. */
  _save() {
    try {
      const data = JSON.stringify(this.getSessionData(), null, 2);
      fs.writeFileSync(this.filePath, data, 'utf8');
    } catch (err) {
      console.error('[LiveAssist] Failed to save session:', err.message);
    }
  }
}

// --- Static helper functions ---

/**
 * Load session metadata from all saved files.
 * @param {string} projectRoot
 * @returns {object[]}
 */
export function listSessions(projectRoot) {
  const sessionsDir = path.join(projectRoot, 'LIVE-ASSIST-SESSIONS');
  if (!fs.existsSync(sessionsDir)) return [];

  const files = fs.readdirSync(sessionsDir)
    .filter(f => f.endsWith('.json'))
    .sort()
    .reverse();

  const sessions = [];
  for (const fileName of files) {
    try {
      const raw = fs.readFileSync(path.join(sessionsDir, fileName), 'utf8');
      const data = JSON.parse(raw);
      const currentRun = data.runs
        ? (data.runs.find(r => r.runId === data.currentRunId) || data.runs[data.runs.length - 1])
        : null;
      const stats = currentRun ? (currentRun.stats || {}) : (data.stats || {});
      sessions.push({
        id: data.id,
        label: data.label || data.config?.agentName || 'Untitled',
        createdAt: data.createdAt,
        endedAt: data.endedAt,
        status: data.status,
        agentName: data.config?.agentName || 'unknown',
        sessionMode: data.config?.sessionMode || 'sliding',
        duration: stats.duration || 0,
        totalChunks: stats.totalChunks || 0,
        totalCards: stats.totalCards || 0,
        totalRuns: data.runs ? data.runs.length : 1,
        fileName,
      });
    } catch {
      // Skip corrupt files
    }
  }
  return sessions;
}

/**
 * Load a full session from disk by ID.
 * @param {string} projectRoot
 * @param {string} sessionId
 * @returns {object|null}
 */
export function loadSession(projectRoot, sessionId) {
  const sessionsDir = path.join(projectRoot, 'LIVE-ASSIST-SESSIONS');
  if (!fs.existsSync(sessionsDir)) return null;

  const files = fs.readdirSync(sessionsDir).filter(f => f.endsWith('.json'));
  for (const fileName of files) {
    try {
      const raw = fs.readFileSync(path.join(sessionsDir, fileName), 'utf8');
      const data = JSON.parse(raw);
      if (data.id === sessionId) {
        data.fileName = fileName;
        return data;
      }
    } catch {
      // Skip
    }
  }
  return null;
}

/**
 * Delete a session file by ID.
 * @param {string} projectRoot
 * @param {string} sessionId
 * @returns {boolean}
 */
export function deleteSession(projectRoot, sessionId) {
  const session = loadSession(projectRoot, sessionId);
  if (!session) return false;
  try {
    const filePath = path.join(projectRoot, 'LIVE-ASSIST-SESSIONS', session.fileName);
    fs.unlinkSync(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Save a session data object back to disk (finds file by ID).
 * @param {string} projectRoot
 * @param {object} sessionData
 * @returns {boolean}
 */
export function saveSessionData(projectRoot, sessionData) {
  const sessionsDir = path.join(projectRoot, 'LIVE-ASSIST-SESSIONS');
  if (!fs.existsSync(sessionsDir)) return false;

  const fileName = sessionData.fileName;
  if (!fileName) return false;

  const filePath = path.join(sessionsDir, fileName);
  try {
    // Remove the transient fileName field before saving
    const { fileName: _, ...dataToSave } = sessionData;
    fs.writeFileSync(filePath, JSON.stringify(dataToSave, null, 2), 'utf8');
    return true;
  } catch (err) {
    console.error('[LiveAssist] Failed to save session data:', err.message);
    return false;
  }
}

/**
 * Load-mutate-save helper for session CRUD operations.
 * Loads session by ID, calls mutator, saves, and returns the session.
 * If mutator returns null, the mutation is aborted and null is returned.
 * @param {string} projectRoot
 * @param {string} sessionId
 * @param {function} mutator - (session) => any; return null to abort
 * @returns {object|null}
 */
function _withSession(projectRoot, sessionId, mutator) {
  const session = loadSession(projectRoot, sessionId);
  if (!session) return null;
  const result = mutator(session);
  if (result === null) return null;
  saveSessionData(projectRoot, session);
  return session;
}

/**
 * Update session label.
 * @param {string} projectRoot
 * @param {string} sessionId
 * @param {string} newLabel
 * @returns {object|null}
 */
export function updateSessionLabel(projectRoot, sessionId, newLabel) {
  return _withSession(projectRoot, sessionId, (session) => {
    session.label = newLabel;
  });
}

/**
 * Delete a specific run from a session.
 * @param {string} projectRoot
 * @param {string} sessionId
 * @param {string} runId
 * @returns {object|null}
 */
export function deleteRun(projectRoot, sessionId, runId) {
  return _withSession(projectRoot, sessionId, (session) => {
    if (!session.runs) return null;
    const idx = session.runs.findIndex(r => r.runId === runId);
    if (idx === -1) return null;
    if (session.runs.length <= 1) return null; // Cannot delete only run
    session.runs.splice(idx, 1);
    if (session.currentRunId === runId) {
      session.currentRunId = session.runs[session.runs.length - 1].runId;
    }
  });
}

/**
 * Update a transcript chunk's text.
 * @param {string} projectRoot
 * @param {string} sessionId
 * @param {string} runId
 * @param {string} chunkId
 * @param {string} newText
 * @returns {object|null}
 */
export function updateChunk(projectRoot, sessionId, runId, chunkId, newText) {
  return _withSession(projectRoot, sessionId, (session) => {
    const run = session.runs.find(r => r.runId === runId);
    if (!run) return null;
    const chunk = run.transcript.find(c => c.chunkId === chunkId);
    if (!chunk) return null;
    chunk.text = newText;
    chunk.edited = true;
    chunk.editedAt = new Date().toISOString();
  });
}

/**
 * Delete a transcript chunk.
 * @param {string} projectRoot
 * @param {string} sessionId
 * @param {string} runId
 * @param {string} chunkId
 * @returns {object|null}
 */
export function deleteChunk(projectRoot, sessionId, runId, chunkId) {
  return _withSession(projectRoot, sessionId, (session) => {
    const run = session.runs.find(r => r.runId === runId);
    if (!run) return null;
    const idx = run.transcript.findIndex(c => c.chunkId === chunkId);
    if (idx === -1) return null;
    run.transcript.splice(idx, 1);
    run.stats.totalChunks = run.transcript.length;
  });
}

/**
 * Update an action card.
 * @param {string} projectRoot
 * @param {string} sessionId
 * @param {string} runId
 * @param {string} cardId
 * @param {object} updates - { title?, summary?, fullContent? }
 * @returns {object|null}
 */
export function updateCard(projectRoot, sessionId, runId, cardId, updates) {
  return _withSession(projectRoot, sessionId, (session) => {
    const run = session.runs.find(r => r.runId === runId);
    if (!run) return null;
    const card = run.cards.find(c => c.cardId === cardId);
    if (!card) return null;
    if (updates.title !== undefined) card.title = updates.title;
    if (updates.summary !== undefined) card.summary = updates.summary;
    if (updates.fullContent !== undefined) card.fullContent = updates.fullContent;
    card.edited = true;
    card.editedAt = new Date().toISOString();
  });
}

/**
 * Delete an action card.
 * @param {string} projectRoot
 * @param {string} sessionId
 * @param {string} runId
 * @param {string} cardId
 * @returns {object|null}
 */
export function deleteCard(projectRoot, sessionId, runId, cardId) {
  return _withSession(projectRoot, sessionId, (session) => {
    const run = session.runs.find(r => r.runId === runId);
    if (!run) return null;
    const idx = run.cards.findIndex(c => c.cardId === cardId);
    if (idx === -1) return null;
    // Also remove from linked chunks
    for (const chunk of run.transcript) {
      const linkIdx = chunk.linkedCards.indexOf(cardId);
      if (linkIdx !== -1) {
        chunk.linkedCards.splice(linkIdx, 1);
      }
    }
    run.cards.splice(idx, 1);
    run.stats.totalCards = run.cards.length;
  });
}
