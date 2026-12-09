/**
 * desk-chat.js -- hold the desk CHAT chord (default Ctrl+Numpad *) anywhere in
 * Windows, speak, release: the words go to an agent as a turn, and its reply is
 * spoken on this PC exactly as the chat's own speech settings say.
 * Design: docs/plans/2026-10-21-desk-chat-hotkey.md.
 *
 * The keyboard, the microphone and the recognizer belong to desk dictation
 * (lib/desk-dictation-service.js); it hands this module finished text through
 * `send` and plays what this module synthesises through `speaker`. Nothing new
 * reaches an agent: the main chat is driven as a CHANNEL ('desk'), the path
 * Telegram uses (MainChatPool#prompt), and a project agent through
 * WorkspaceAgentManager#prompt, the path its own panel uses.
 *
 * TARGET (voice.json `desk.chatTarget`, read at every press): 'general' is the
 * chat the desk channel drives (MainChatPool#channelChatId: kept while it
 * exists, else the most recent Pi chat); 'workspace:<id>' is that project's
 * default chat. `chatConversation: 'new'` opens a fresh chat first instead.
 *
 * SPEECH follows voice.json `output` and nothing else: spoken only when
 * `enabled` and `autoplay`, sentence by sentence in 'live' mode (the server's
 * own sentence cutter, lib/reply-speaker.js) or the last turn once at the end
 * in 'final' mode (the client's rule, useChatTts), in the chat's voice, speed
 * and volume. `output.autoplay` is the DESK switch only: a dashboard tab
 * speaks just the turns it started itself (docs/plans/2026-10-27-tts-per-device-spec.md
 * D1/D5), and a desk turn is started by no tab, so no tab ever reads it aloud and
 * this never defers to one -- whenever `enabled && autoplay`, the desk speaks it.
 * The voice is always kokoro -- there is no browser here to use the browser
 * backend.
 */
import { createReplySpeaker } from './reply-speaker.js';
import { normalizeTextForTts } from './tts-text-normalizer.js';
import { segmentForSpeech } from './tts-segmentation.js';
import { SERVER_TTS_ENGINES } from '../../../core/tts-engines.js';
import { parseDeskChatTarget } from '../../../core/voice-config.js';

export const DESK_CHANNEL = 'desk';
const SOURCE_TAG = '[via desk]';

/**
 * The PCM16 mono samples and rate inside a WAV (what TTSService.synthesize
 * returns). Anything else is refused: the helper plays exactly PCM16 mono.
 * @param {Buffer} buf
 * @returns {{ pcm: Buffer, rate: number }}
 */
export function wavToPcm16(buf) {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('the synthesised audio is not a WAV');
  }
  let rate = 0;
  for (let at = 12; at + 8 <= buf.length;) {
    const id = buf.toString('ascii', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === 'fmt ') {
      const format = buf.readUInt16LE(body);
      const channels = buf.readUInt16LE(body + 2);
      const bits = buf.readUInt16LE(body + 14);
      if (format !== 1 || bits !== 16) throw new Error(`the synthesised WAV is not PCM16 (format ${format}, ${bits} bits)`);
      if (channels !== 1) throw new Error(`the synthesised WAV is not mono (${channels} channels)`);
      rate = buf.readUInt32LE(body + 4);
    } else if (id === 'data') {
      if (!rate) throw new Error('the synthesised WAV has its data before its format');
      return { pcm: buf.subarray(body, Math.min(body + size, buf.length)), rate };
    }
    at = body + size + (size % 2);
  }
  throw new Error('the synthesised WAV has no data chunk');
}

/**
 * A copy of `pcm` at `volume` percent (voice.json output.volume, 0..100).
 * @param {Buffer} pcm
 * @param {number} volume
 */
function atVolume(pcm, volume) {
  const gain = Math.max(0, Math.min(100, volume)) / 100;
  if (gain === 1) return pcm;
  const out = Buffer.alloc(pcm.length - (pcm.length % 2));
  for (let i = 0; i < out.length; i += 2) out.writeInt16LE(Math.round(pcm.readInt16LE(i) * gain), i);
  return out;
}

/**
 * @param {object} deps
 * @param {any} deps.mainChats - MainChatPool
 * @param {any} deps.workspaceAgents - WorkspaceAgentManager
 * @param {{ resolve: () => { engine: string }, start: (voice?: string) => Promise<void>, synthesize: (text: string, opts: object) => Promise<{audio: Buffer}> }} deps.tts
 * @param {() => any} deps.readConfig - the voice config (readVoiceConfig), read per press and per reply
 * @param {{ speak: (pcm: Buffer, rate: number) => void, stop: () => void }} deps.speaker - desk dictation's helper
 * @param {number} [deps.acceptWindowMs] - how long a prompt may take to be refused before the turn counts as sent
 * @param {Pick<Console, 'log' | 'warn'>} [deps.logger]
 */
export function createDeskChat({ mainChats, workspaceAgents, tts, readConfig, speaker, acceptWindowMs = 1500, logger = console }) {
  const log = (m) => logger.log(`[DeskChat] ${m}`);
  const warn = (m) => logger.warn(`[DeskChat] ${m}`);

  /**
   * The desk turn whose reply is being followed, or null. ONE at a time: a new
   * desk turn ends the previous one's speech.
   * @type {null | { kind: 'general' | 'workspace', chatId: string, workspaceId?: string,
   *   speak: boolean, mode: string, output: any, first: boolean,
   *   observer: (ev: any) => void, unsubscribe: (() => void) | null, lastTurn: string, turnText: string }}
   */
  let run = null;
  /** Bumped by every stop; a synthesis that finishes under an older one is dropped. */
  let generation = 0;
  /** Pieces are synthesised and handed over strictly in order. */
  let chain = Promise.resolve();

  // Registered once: every main chat's router broadcasts to every channel.
  mainChats.registerChannel(DESK_CHANNEL, (event) => {
    if (!run || run.kind !== 'general') return;
    if (event.chatId !== run.chatId || event.sourceChannel !== DESK_CHANNEL) return;
    run.observer(event);
  });

  function endRun() {
    if (!run) return;
    run.unsubscribe?.();
    run = null;
  }

  /** One piece of reply text: queue it for the desk helper. */
  function say(r, text) {
    if (run !== r || !r.speak) return;
    const { engine } = tts.resolve();
    const segments = segmentForSpeech(normalizeTextForTts(text), { ...SERVER_TTS_ENGINES[engine].pieces, isFirst: r.first });
    if (!segments.length) return;
    r.first = false;
    const gen = generation;
    // Voice and speed are the selected engine's own, resolved by the speech
    // service from voice.json; naming kokoro's here would break on pocket.
    const { volume } = r.output;
    chain = chain.then(async () => {
      for (const segment of segments) {
        if (gen !== generation) return;
        await tts.start();
        const { audio } = await tts.synthesize(segment);
        if (gen !== generation) return;
        const { pcm, rate } = wavToPcm16(audio);
        speaker.speak(atVolume(pcm, volume), rate);
      }
    }).catch((err) => warn(`the reply could not be spoken: ${err.message}`));
  }

  /** The event observer for one run, per voice.json output.autoplayMode. */
  function makeObserver(r) {
    const isEnd = (ev) => ev.type === 'agent_end' || ev.type === 'error';
    if (r.mode === 'live') {
      const cutter = createReplySpeaker({
        dispatch: () => {},
        send: (m) => { if (m.type === 'speech_piece') say(r, m.text); },
      });
      cutter.configure({ live: true, backend: 'browser' });
      return (ev) => {
        cutter.observe(ev);
        if (isEnd(ev) && run === r) endRun();
      };
    }
    // 'final': the last completed turn's text, once, at the end of the run.
    return (ev) => {
      if (ev.type === 'text_delta' && typeof ev.delta === 'string') r.turnText += ev.delta;
      if (ev.type === 'turn_end') {
        if (r.turnText.trim()) r.lastTurn = r.turnText;
        r.turnText = '';
      }
      if (isEnd(ev)) {
        if (ev.type === 'agent_end') say(r, r.turnText.trim() || r.lastTurn);
        if (run === r) endRun();
      }
    };
  }

  /** Stop speaking now and follow nothing more of the current reply. */
  function silence() {
    generation += 1;
    speaker.stop();
    if (run) run.speak = false;
  }

  /** Wait for a prompt long enough to catch an immediate refusal, not for the turn. */
  async function accepted(promise) {
    let timer;
    const windowOver = new Promise((resolve) => { timer = setTimeout(resolve, acceptWindowMs); });
    promise.catch((err) => warn(`the desk turn failed after it was sent: ${err.message}`));
    try {
      await Promise.race([promise, windowOver]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Send one spoken turn to the configured agent. Resolves once it is on its
   * way; rejects (with a message the helper logs beside its fail tone) when the
   * target is gone or the prompt is refused at once.
   * @param {string} text
   */
  async function send(text) {
    const { desk, output } = readConfig();
    const target = parseDeskChatTarget(desk.chatTarget);
    const fresh = desk.chatConversation === 'new';
    silence();
    endRun();

    const base = {
      speak: !!(output.enabled && output.autoplay), mode: output.autoplayMode, output,
      first: true, unsubscribe: null, lastTurn: '', turnText: '',
      observer: /** @type {(ev: any) => void} */ (() => {}),
    };
    if (target.kind === 'general') {
      const chatId = fresh ? await mainChats.resetChannelChat(DESK_CHANNEL) : mainChats.channelChatId(DESK_CHANNEL);
      const message = {
        id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        role: 'user',
        content: `${SOURCE_TAG} ${text}`,
        timestamp: Date.now(),
        channelId: DESK_CHANNEL,
      };
      mainChats.appendChannelHistory(DESK_CHANNEL, message);
      mainChats.broadcastUserMessage(message);
      const r = { ...base, kind: /** @type {const} */ ('general'), chatId };
      r.observer = makeObserver(r);
      run = r;
      log(`sending ${text.length} chars to the main chat ${chatId}`);
      await accepted(mainChats.prompt(DESK_CHANNEL, text, null, { sourceTag: SOURCE_TAG }));
      return;
    }

    const { workspaceId } = target;
    const chatId = fresh
      ? (await workspaceAgents.createChat(workspaceId, { backend: 'pi' })).id
      : workspaceAgents.defaultChatId(workspaceId);
    const r = { ...base, kind: /** @type {const} */ ('workspace'), chatId, workspaceId };
    r.observer = makeObserver(r);
    run = r;
    r.unsubscribe = workspaceAgents.subscribe(workspaceId, chatId, (ev) => { if (run === r) r.observer(ev); });
    log(`sending ${text.length} chars to project ${workspaceId}, chat ${chatId}`);
    try {
      await accepted(Promise.resolve(workspaceAgents.prompt(workspaceId, chatId, { text: `${SOURCE_TAG} ${text}` })));
    } catch (err) {
      if (run === r) endRun();
      throw err;
    }
  }

  return { send, silence };
}
