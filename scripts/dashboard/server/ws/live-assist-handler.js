import { WebSocketServer, WebSocket } from 'ws';
import { safeSend } from '../lib/ws-helpers.js';
import path from 'path';
import { LiveAssistSession, loadSession, updateSessionLabel } from '../lib/live-assist-session.js';
import { attachRealtimeAV } from '../lib/realtime-av.js';
import { createFrameBuffer } from '../lib/frame-buffer.js';
import { resolveVisionConfig } from '../lib/vision-config.js';
import { readAdvancedSettings } from '../../../core/file-ops.js';
import { DEFAULT_SETTINGS } from '../../../core/default-settings.js';
import { loadAgentRole, renderAgentRoleBlock, DEFAULT_AGENT_ROLE_MAX_CHARS } from '../../../core/agent-role.js';
import { generateLiveAssistReflectionPrompt, runReflection } from '../../../supervisor/self-evolution.js';
import { readVoiceConfig } from '../../../core/voice-config.js';
import { finalizeRoutedTranscript } from '../../../core/voice-routing.js';

/**
 * Finalize a Live Assist transcript through THE shared helper
 * (core/voice-routing.js), which owns the endword tail strip and the routing
 * head strip together. It exists in that shape because on 2026-08-19 the tail
 * strip shipped at ONE of its two delivery sites -- this one was missing --
 * while every client test stayed green; a site that asks the helper for a
 * finished transcript cannot forget a strip it does not perform.
 *
 * `routing: undefined` is DELIBERATE, not an omission: Live Assist does not
 * participate in agent routing in v1 (design section 8), so only the
 * end-phrase strip runs here and the helper can never cancel a turn.
 *
 * Read per transcript rather than captured at connect, so switching the mode in
 * settings takes effect on the next utterance instead of the next reconnect --
 * the same reason `chunkTimeoutMs` re-reads its setting below.
 *
 * @param {string} projectRoot
 * @param {string} text
 * @returns {string} the instruction, or '' when the phrase was the whole thing
 */
function finalizeTranscript(projectRoot, text) {
  let endpoint;
  try {
    endpoint = readVoiceConfig(path.join(projectRoot, 'CONFIG')).endpoint;
  } catch {
    return text;   // unreadable config must not silence the user
  }
  return finalizeRoutedTranscript(text, {
    routing: undefined,
    endpointMode: endpoint?.mode,
    endPhrases: endpoint?.phrases || [],
  }).text;
}

/**
 * Send JSON to a WebSocket client (with readyState guard).
 * @param {WebSocket} ws
 * @param {object} data
 */


/**
 * Load an agent's prompt body from AGENTS/{name}.md.
 *
 * Delegates to the shared reader so voice and the supervisor obey one rule. This
 * used to swallow a missing file and return '', which started a voice session
 * with no persona and nothing said -- the caller cannot tell that apart from an
 * agent whose role happens to be empty.
 *
 * @param {string} projectRoot
 * @param {string} agentName
 * @returns {string} the role body, frontmatter stripped, then the agent's MEMORY.md block
 * @throws if the named agent file is missing or over the cap
 */
export function loadAgentDescription(projectRoot, agentName) {
  const settings = readAdvancedSettings(projectRoot) || {};
  const maxChars = settings.agent_role_max_chars ?? DEFAULT_AGENT_ROLE_MAX_CHARS;
  // Live Assist builds Pi sessions only; agents carry no harness, so there is
  // nothing to refuse here.
  const { body, memory, skills } = loadAgentRole(
    path.join(projectRoot, 'AGENTS'), agentName, { maxChars }
  );
  return renderAgentRoleBlock(agentName, body, memory, skills);
}

/**
 * Set up WebSocket handler for Live Assist.
 * @param {string} projectRoot
 * @param {{ sttService?: any, ttsService?: any, turnService?: any,
 *           getTurnThreshold?: () => number,
 *           _makeSession?: (root: string, config: any, existing?: any) => any,
 *           _readSettings?: () => any }} [services]
 * @returns {{ wss: WebSocketServer }}
 */
export function setupLiveAssistWebSocket(projectRoot, {
  sttService, ttsService, turnService, getTurnThreshold,
  // Injectable so a test can control chunk TIMING, which is the only way to
  // observe that a queued chunk keeps its own frames.
  _makeSession = (root, config, existing) => new LiveAssistSession(root, config, existing),
  // Injectable so the chunk ceiling can be exercised without a data root.
  _readSettings = () => readAdvancedSettings(projectRoot),
} = {}) {
  const wss = new WebSocketServer({ noServer: true });

  wss.on('connection', (ws) => {
    console.log('[LiveAssist WS] Client connected');

    /** @type {LiveAssistSession|null} */
    let session = null;
    let isProcessing = false;
    const chunkQueue = [];

    // The last few screen frames this connection has sent, in memory only.
    // One per connection, not per session: a share can outlive a session stop,
    // and a frame that arrives between sessions should not be a protocol error.
    const frames = createFrameBuffer();

    /** @type {any} */
    const connectionId = 'ws-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    const av = attachRealtimeAV(ws, {
      sttService, ttsService, turnService, getTurnThreshold, sttConnectionId: connectionId,
      // Feed every FINAL transcript into this session's agent queue. The shared
      // module sends results to the client; this is what makes the agent
      // actually answer, and losing it is why live-assist showed live STT with
      // no reply. `session` / `chunkQueue` / processQueue are declared above and
      // resolved at call time.
      onSttResult: (result) => {
        if (result.type === 'stt_final' && session && result.text && session.status !== 'paused') {
          // Live Assist delivers transcripts SERVER-side -- its socket passes
          // `sttResult: null`, so the client hook that finalizes the transcript
          // for every other surface never sees this text. Without this the agent
          // reads "...run the tests over to you" verbatim, which degrades the
          // answer in the way that reads as a wrong answer rather than an error.
          // The SAME shared finalize helper the client hook calls, never a copy.
          const text = finalizeTranscript(projectRoot, result.text);
          if (!text) return;   // the phrase alone is not an instruction
          chunkQueue.push({
            chunkId: result.chunkId,
            text,
            timestamp: result.timestamp,
            // Taken NOW, not when the queue reaches this chunk. The queue is
            // serialized and a chunk can take MINUTES on a local model, so
            // dequeue time can be a different screen -- or, after stop_share, no
            // screen at all, answered with no error.
            frames: frames.take(),
          });
          processQueue();
        }
      },
    });


    /**
     * Ceiling on a whole chunk: the vision read PLUS the reasoning turn it
     * feeds. Read per chunk rather than captured at connect, so raising it does
     * not need a reconnect.
     *
     * It was a hardcoded 90s, which is a hosted-model number. On a loaded
     * consumer GPU a local 9B took 139.8s for one turn and a vision read alone
     * 315.7s, so the old constant killed every local answer mid-sentence.
     */
    function chunkTimeoutMs() {
      let settings;
      try {
        settings = _readSettings() || {};
      } catch {
        return DEFAULT_SETTINGS.live_assist_chunk_timeout_ms;
      }
      const total = settings.live_assist_chunk_timeout_ms ?? DEFAULT_SETTINGS.live_assist_chunk_timeout_ms;
      // The relationship between the two timeouts cannot be validated on write
      // -- a settings PUT may carry either field alone -- so it is checked here,
      // where both are known. A warning, not a throw: the run can still succeed
      // if the reader happens to be quick, and refusing to start would be worse
      // than saying so.
      //
      // Through the RESOLVED cascade, not the legacy field alone: Phase B put
      // `screen_vision` above `live_assist_vision`, so reading the old key
      // meant a user who set the new one got no warning at all -- while the new
      // one is what actually governs the read.
      const vision = resolveVisionConfig({}, settings)?.timeoutMs;
      if (vision && vision >= total) {
        console.warn(`[LiveAssist WS] vision timeout ${vision}ms >= chunk timeout ${total}ms; ` +
          'a slow read will strand the reasoning turn it feeds');
      }
      return total;
    }

    /** Wrap a promise with a timeout. Rejects with Error if timeout expires. */
    function withTimeout(promise, ms, label) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
        promise.then(
          (val) => { clearTimeout(timer); resolve(val); },
          (err) => { clearTimeout(timer); reject(err); }
        );
      });
    }

    let queueDrainResolvers = [];

    /** Process queued transcript chunks sequentially, each under chunkTimeoutMs(). */
    async function processQueue() {
      if (isProcessing) return;
      isProcessing = true;

      try {
        while (chunkQueue.length > 0) {
          const { chunkId, text, timestamp, frames: chunkFrames } = chunkQueue.shift();
          try {
            await withTimeout(
              session.processChunk(chunkId, text, timestamp, (event) => {
                safeSend(ws, event);
              }, chunkFrames),
              chunkTimeoutMs(),
              'processChunk'
            );
          } catch (err) {
            console.error('[LiveAssist WS] Chunk processing error:', err.message);
            if (err.message.includes('timed out')) {
              try { session.agentSession?.abort(); } catch {}
            }
            safeSend(ws, { type: 'chunk_noop', chunkId });
            safeSend(ws, { type: 'error', message: 'Chunk processing failed: ' + err.message });
          }
        }
      } finally {
        isProcessing = false;
        for (const resolve of queueDrainResolvers) resolve();
        queueDrainResolvers = [];
      }
    }

    /** Returns a promise that resolves once all in-flight chunk processing finishes. */
    function waitForQueueDrain() {
      if (!isProcessing) return Promise.resolve();
      return new Promise((resolve) => { queueDrainResolvers.push(resolve); });
    }

    ws.on('message', async (raw, isBinary) => {
      // Handle binary audio frames for server-side STT
      if (isBinary) {
        av.handleBinary(raw);
        return;
      }

      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        safeSend(ws, { type: 'error', message: 'Invalid JSON' });
        return;
      }

      // --- Screen frames -----------------------------------------------------
      // FIRST, and synchronously, for two reasons. It must not queue behind
      // `av.handleMessage`'s serialized AV chain, where a frame would land after
      // the utterance it belongs to. And the buffer itself has no awaits, so two
      // frames arriving back to back cannot interleave -- `ws.on('message')`
      // does not await this handler (see realtime-av.js:115).
      //
      // Frames are JSON, not tagged binary: everything binary on this socket is
      // untagged PCM16, so a discriminator byte would mean choosing a magic
      // value that real audio could contain.
      if (msg.type === 'screen_frame') {
        const res = frames.push(msg);
        if (res.ok) {
          safeSend(ws, { type: 'frame_ack', buffered: frames.describe().length });
        } else {
          // The sharer is told and the frame is dropped. A bad frame costs that
          // frame, never the connection.
          safeSend(ws, { type: 'frame_rejected', error: res.error });
        }
        return;
      }

      if (msg.type === 'stop_share') {
        frames.clear();
        safeSend(ws, { type: 'share_stopped' });
        return;
      }

      // --- Voice (STT streaming, end-of-turn, TTS) ---
      // ONE shared implementation for every socket. Live Assist keeps its page,
      // its own session and its own protocol -- it just stops re-implementing
      // voice, which is how its TTS had drifted to a whole-text path with no
      // segmentation and no retry while chat got both.
      if (await av.handleMessage(msg)) return;

      switch (msg.type) {
        case 'start_session': {
          if (session) {
            safeSend(ws, { type: 'error', message: 'Session already active' });
            return;
          }

          const config = msg.config || {};

          if (config.agentName && !config.agentDescription) {
            config.agentDescription = loadAgentDescription(projectRoot, config.agentName);
          }

          session = _makeSession(projectRoot, config);
          console.log(`[LiveAssist WS] Session started: ${session.id}`);
          safeSend(ws, { type: 'session_started', sessionId: session.id });
          break;
        }

        case 'resume_session': {
          if (session) {
            safeSend(ws, { type: 'error', message: 'Session already active' });
            return;
          }

          const { sessionId, contextMode } = msg;
          if (!sessionId || !contextMode) {
            safeSend(ws, { type: 'error', message: 'Missing sessionId or contextMode' });
            return;
          }

          const existingData = loadSession(projectRoot, sessionId);
          if (!existingData) {
            safeSend(ws, { type: 'error', message: 'Session not found' });
            return;
          }

          const config = existingData.config || {};
          if (config.agentName && !config.agentDescription) {
            config.agentDescription = loadAgentDescription(projectRoot, config.agentName);
          }

          session = _makeSession(projectRoot, config, existingData);

          const contextSummary = contextMode === 'fresh' ? session._buildResumeContextSummary() : undefined;
          const priorRunId = session.currentRunId;
          const newRunId = session.createNewRun({
            mode: contextMode,
            priorRunId,
            contextSummary,
          });

          if (contextMode === 'full') {
            try {
              await session._initAgentWithHistory();
            } catch (err) {
              console.error('[LiveAssist WS] Failed to init with history:', err.message);
              safeSend(ws, { type: 'error', message: 'Failed to load session history: ' + err.message });
            }
          }

          console.log(`[LiveAssist WS] Session resumed: ${session.id}, run: ${newRunId}, mode: ${contextMode}`);
          safeSend(ws, { type: 'session_resumed', sessionId: session.id, runId: newRunId });
          break;
        }

        case 'transcript_chunk': {
          if (!session) {
            safeSend(ws, { type: 'error', message: 'No active session' });
            return;
          }

          const { chunkId, text, timestamp } = msg;
          if (!chunkId || !text) {
            safeSend(ws, { type: 'error', message: 'Missing chunkId or text' });
            return;
          }

          chunkQueue.push({ chunkId, text, timestamp: timestamp || new Date().toISOString(), frames: frames.take() });
          processQueue();
          break;
        }

        case 'pause_session': {
          if (!session) {
            safeSend(ws, { type: 'error', message: 'No active session' });
            return;
          }
          session.pause();
          chunkQueue.length = 0;  // Discard any queued chunks
          console.log(`[LiveAssist WS] Session paused: ${session.id}`);
          safeSend(ws, { type: 'session_paused' });
          break;
        }

        case 'unpause_session': {
          if (!session) {
            safeSend(ws, { type: 'error', message: 'No active session' });
            return;
          }
          session.unpause();
          console.log(`[LiveAssist WS] Session unpaused: ${session.id}`);
          safeSend(ws, { type: 'session_unpaused' });
          break;
        }

        case 'update_config': {
          if (!session) {
            safeSend(ws, { type: 'error', message: 'No active session' });
            return;
          }

          const updates = msg.config || {};

          if (updates.agentName && updates.agentName !== 'custom' && updates.agentDescription === undefined) {
            updates.agentDescription = loadAgentDescription(projectRoot, updates.agentName);
          }

          const result = session.updateConfig(updates);
          if (!result.ok) {
            safeSend(ws, { type: 'error', message: result.error });
            return;
          }

          console.log(`[LiveAssist WS] Config updated for session: ${session.id}`);
          safeSend(ws, {
            type: 'config_updated',
            config: {
              agentName: session.config.agentName,
              agentDescription: session.config.agentDescription,
              skills: session.config.skills || [],
            },
          });
          break;
        }

        case 'stop_session': {
          if (!session) {
            safeSend(ws, { type: 'error', message: 'No active session' });
            return;
          }

          // Drain in-flight audio; keep the STT stream alive for the next session.
          await av.flush();

          const stoppedSession = session;
          const stoppedSessionId = session.id;

          // Null out session and clear queue to prevent new chunks
          session = null;
          chunkQueue.length = 0;

          // Send session_ended immediately so the client transitions to review
          console.log(`[LiveAssist WS] Session stopped: ${stoppedSessionId}`);
          safeSend(ws, { type: 'session_ended' });

          // Generate title asynchronously -- does not block the client
          (async () => {
            try {
              // Wait for in-flight chunks before using the Pi SDK session
              await withTimeout(waitForQueueDrain(), 30000, 'waitForQueueDrain');

              // suggestTitle needs the agent session alive, so call before stop()
              const suggestedTitle = await withTimeout(stoppedSession.suggestTitle(), 30000, 'suggestTitle');
              if (suggestedTitle) {
                updateSessionLabel(projectRoot, stoppedSessionId, suggestedTitle);
                safeSend(ws, { type: 'title_suggestion', title: suggestedTitle });
              }
            } catch (err) {
              console.error('[LiveAssist WS] suggestTitle skipped:', err.message);
            }

            // Self-evolution: reflect before destroying session
            try {
              const seCheck = readAdvancedSettings(projectRoot).self_evolution || {};
              if (seCheck.enabled && seCheck.reflect_contexts?.live_assist && stoppedSession.agentSession) {
                const meta = stoppedSession.getSessionMeta();
                const durationSec = String(meta.duration || 0);
                const includeUserLearning = seCheck.user_learning_enabled !== false;
                // 'custom' is the client's sentinel for a free-text description
                // with no agent file behind it (SessionSetup.tsx, and the same
                // test guards updateConfig and SessionHistory here). Attributing
                // to it would invent an expert named "custom" on the Expert Page
                // and pool unrelated sessions under it.
                const agentName = meta.agentName === 'custom' ? null : meta.agentName;
                const prompt = generateLiveAssistReflectionPrompt(meta.totalChunks || 0, durationSec, { includeUserLearning, agentName });
                const timeout = seCheck.reflection_timeout_ms || 180000;
                const result = await runReflection(stoppedSession.agentSession, prompt, timeout);
                if (result?.selfScore != null) {
                  console.log(`[LiveAssist WS] Self-evolution reflection completed (self-score: ${result.selfScore}).`);
                } else {
                  console.log('[LiveAssist WS] Self-evolution reflection completed (no self-score).');
                }
              }
            } catch (err) {
              console.warn('[LiveAssist WS] Self-evolution reflection failed:', err.message);
            } finally {
              try { stoppedSession.stop(); } catch (err) {
                console.error('[LiveAssist WS] session.stop() error:', err.message);
              }
            }
          })();
          break;
        }

        default:
          safeSend(ws, { type: 'error', message: `Unknown message type: ${msg.type}` });
      }
    });

    ws.on('close', async () => {
      console.log('[LiveAssist WS] Client disconnected');
      await av.cleanup();
      if (session) {
        try { await session.stop(); } catch { /* best-effort */ }
        session = null;
      }
    });

    ws.on('error', (err) => {
      console.error('[LiveAssist WS] Error:', err.message);
    });
  });

  return { wss };
}

