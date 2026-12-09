/**
 * Voice REST API -- read/write CONFIG/voice.json, the single source of truth for
 * every voice setting (input/mic, wake word, endpointing, output/TTS).
 *
 * The response always carries the DERIVED STT model alongside the language
 * (resolveSttModel is pure, so the route and any caller cannot disagree).
 *
 * PUT is a PATCH in spirit: it merges, so a settings UI can save one field
 * without resending the whole config. Validation lives in the store and
 * translates to 400 here -- the route invents no defaults of its own.
 *
 * IT ALSO PUSHES. `wake.listener` names the ONE device that listens for the wake
 * word, so a device that just lost the lease has to find out on its own -- it is
 * not the one that made the change. That rides the app's existing multiplexed
 * SSE connection as the `voice` topic (lib/stream-hub.js), NOT a new EventSource
 * and NOT a poll: a browser allows six HTTP/1.1 connections per ORIGIN, shared
 * with every lazy chunk and API call, and this app already spent them once.
 *
 * The optional `onChange` hook is the same push aimed inward: the SERVER itself
 * has to react to some of these settings (turning `output.enabled` off releases
 * the kokoro worker pool), and this route is the only writer of voice.json, so
 * it is the only place that knows the moment a setting changed.
 */
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import { withErrorHandler } from '../../lib/route-helpers.js';
import {
  readVoiceConfig, writeVoiceConfig, resolveSttModel, VOICE_SECTIONS, DESK_CUES, DESK_STOP_MODES, DESK_OUTPUTS,
  parseDeskChatTarget,
} from '../../../../core/voice-config.js';
import { HOTKEY_KEYS, MODIFIER_ORDER, parseHotkey, HEADSET_HOTKEY } from '../../../../core/desk-hotkeys.js';
import { readShortcuts, writeShortcuts, ShortcutError, TERMINAL_AGENTS } from '../../../../core/desk-shortcuts.js';
import { isReservedTarget } from '../../../../core/voice-routing.js';
import { toTerminalInput } from '../../../../core/terminal-dictation.js';
import { readCueManifest, UnknownCueAgentError } from '../../lib/voice-cue-render.js';
import { listInstalledWakeHeads, headIdOfFile } from '../../lib/wake-heads.js';
import { BUILTIN_WAKE_HEADS } from '../../../../core/voice-wake-set.js';
import { systemPaste as realSystemPaste, resolveSystemPasteMode } from '../../lib/system-paste.js';

/** Shape the wire response: full config + the derived model. */
function present(cfg) {
  return { ...cfg, model: resolveSttModel(cfg.language) };
}

export default function voiceRouter(configDir, {
  hub,
  onChange,
  cuesDir,
  // Trained wake-word heads (`<id>.onnx`); defaults beside voice.json like cuesDir.
  wakeHeadsDir,
  // The ONE cue renderer (lib/voice-cue-render.js#createCueRenderer). Needed
  // by POST /cues/agent (a router built without one answers that 503) and by
  // the `voice-cues` topic, which watches its `events`.
  cueRenderer,
  wsManager,
  // Injected so a test can exercise the MODE GATE without driving the real
  // keyboard of the machine running the suite. The default is the real one, so
  // production wiring stays a plain `voiceRouter(CONFIG_DIR, {...})`.
  systemPaste = realSystemPaste,
  // lib/desk-dictation-service.js: the desk dictation helper's live status and
  // its composer-delivery registry (claim / settle). Optional like the others;
  // a router built without one answers 503 below.
  deskDictation,
  // lib/voice-config-cache.js: told after every successful write so the speech
  // service never serves the old config. Optional like the others.
  voiceConfigCache,
} = {}) {
  const router = Router();
  // Falls back to the conventional location under the SAME config dir the rest
  // of this router writes to, so a caller that predates cues still finds them.
  const resolvedCuesDir = cuesDir || path.join(configDir, 'voice-cues');
  const resolvedWakeHeadsDir = wakeHeadsDir || path.join(configDir, 'wake-heads');

  // Poked in process by the PUT below rather than watching voice.json: this
  // route is the only writer, and a file watcher would add a chokidar instance
  // plus its settle delay to a change that has to reach another device fast.
  // The snapshot is the SAME shape GET returns, so a client can mirror it
  // straight into the cache the GET fills.
  const voiceEvents = new EventEmitter();
  if (hub) {
    hub.register({
      name: 'voice',
      compute: () => present(readVoiceConfig(configDir)),
      watch: voiceEvents,
      debounceMs: 100,
    });
    // The cue manifest, pushed. A page caches it forever, but a voice or speed
    // change re-renders the files and DELETES the old ones, so a page that kept
    // its copy names files that are gone. The renderer is the only manifest
    // writer and announces every write; a router built without one has nothing
    // to announce, so the topic still answers (snapshot on connect) and stays quiet.
    hub.register({
      name: 'voice-cues',
      compute: () => readCueManifest(resolvedCuesDir),
      watch: cueRenderer?.events ?? new EventEmitter(),
      debounceMs: 100,
    });
  }

  /**
   * The rendered-cue manifest: stage -> agent phrase -> list of file names.
   *
   * A LIST, because the client picks one at random per play -- a single fixed
   * phrase per event becomes a tone you stop hearing after a day. Fetched once
   * and cached by the client; playback itself is a plain file read, never a
   * synthesis, because a cue that arrives late is worse than no cue.
   */
  router.get('/cues', withErrorHandler('read voice cues', (req, res) => {
    res.json(readCueManifest(resolvedCuesDir));
  }));

  /**
   * Render one roster agent's `{agent}` cue lines, and answer the new manifest.
   *
   * Lazy on purpose: rendering every templated line for every roster row on
   * each save was 258 files per render on the live root (48 agents), all queued
   * on the kokoro worker live replies share. The client asks the first time it
   * plays a cue for an agent with nothing rendered, plays the agentless line or
   * the beep meanwhile, and swaps in the returned manifest so the NEXT play
   * speaks. The synthesis is background priority; this request waits for it,
   * the play path never does.
   */
  router.post('/cues/agent', withErrorHandler('render agent voice cues', async (req, res) => {
    const phrase = req.body?.phrase;
    if (typeof phrase !== 'string' || !phrase.trim()) {
      res.status(400).json({ error: 'phrase must be a non-empty string' });
      return;
    }
    if (!cueRenderer) {
      res.status(503).json({ error: 'no cue renderer is configured on this server' });
      return;
    }
    try {
      const manifest = await cueRenderer.ensureAgent(phrase);
      res.json({ manifest });
    } catch (err) {
      if (err instanceof UnknownCueAgentError) {
        res.status(400).json({ error: err.message });
        return;
      }
      throw err;
    }
  }));

  /**
   * One rendered cue file.
   *
   * The name is matched against a strict pattern rather than joined straight
   * onto the directory: this path is built from a manifest the client holds, and
   * an unchecked join here is a directory traversal out of DATA_ROOT.
   */
  router.get('/cues/:file', withErrorHandler('read voice cue', (req, res) => {
    const name = req.params.file;
    if (!/^[a-zA-Z0-9._-]+\.wav$/.test(name) || name.includes('..')) {
      res.status(400).json({ error: 'invalid cue file name' });
      return;
    }
    const full = path.join(resolvedCuesDir, name);
    if (!fs.existsSync(full)) {
      // A 404 is a real answer here: the client falls back to the beep and says
      // which stage was missing, rather than playing nothing and looking dead.
      res.status(404).json({ error: 'cue not rendered' });
      return;
    }
    res.type('audio/wav').sendFile(full);
  }));

  /**
   * The wake-head catalog: the built-in heads plus every trained `<id>.onnx`,
   * scanned per request so an installed head appears without a restart. The url
   * carries the file's sha so the service worker's cache-first entry is replaced
   * when a head is retrained.
   */
  router.get('/wake-heads', withErrorHandler('read wake heads', async (req, res) => {
    const trained = await listInstalledWakeHeads(resolvedWakeHeadsDir);
    res.json({ heads: [...BUILTIN_WAKE_HEADS.map((h) => ({ ...h, names: [...h.names] })), ...trained] });
  }));

  /** One trained head. The name is matched against the id pattern, never joined raw (traversal). */
  router.get('/wake-heads/:file', withErrorHandler('read wake head', async (req, res) => {
    const id = headIdOfFile(req.params.file);
    if (!id) {
      res.status(400).json({ error: 'invalid wake head file name' });
      return;
    }
    const full = path.join(resolvedWakeHeadsDir, `${id}.onnx`);
    if (!await fs.promises.stat(full).then((s) => s.isFile(), () => false)) {
      res.status(404).json({ error: `wake head "${id}" is not installed` });
      return;
    }
    res.type('application/octet-stream').sendFile(full);
  }));

  /**
   * Desk dictation (docs/plans/2026-10-16-desk-dictation.md): what the helper
   * is doing right now, plus the key table and sound themes the settings page
   * builds its controls from -- served rather than mirrored in the client, so
   * the page can only offer a chord the validator will accept. The stop modes,
   * outputs and the headset key (docs/plans/2026-10-21-headset-button.md) ride
   * along for the same reason.
   */
  router.get('/desk-dictation', withErrorHandler('desk dictation status', (req, res) => {
    if (!deskDictation) {
      res.status(503).json({ error: 'desk dictation is not wired on this server' });
      return;
    }
    res.json({
      status: deskDictation.status(),
      keys: HOTKEY_KEYS.map(({ name, label, bareSafe }) => ({ name, label, bareSafe })),
      modifiers: MODIFIER_ORDER,
      cues: DESK_CUES,
      stopModes: DESK_STOP_MODES,
      outputs: DESK_OUTPUTS,
      headsetHotkey: HEADSET_HOTKEY,
    });
  }));

  /**
   * Composer deliveries (docs/plans/2026-10-21-headset-button.md): a desk
   * dictation whose output is `composer` / `composer_send` is pushed on the
   * `desk-delivery` topic and every open tab races to claim it, delayed by its
   * focus and visibility. The FIRST claim gets the text (200), any later one
   * 409, an id that is gone (settled, or handed to the clipboard after 4 s)
   * 404. The winner settles with its outcome; 'failed' sends the text to the
   * Windows clipboard with the fail tone, so the words are never lost.
   * `visibility` / `focused` are accepted for the log; the delay that uses
   * them is the client's.
   */
  const noDesk = (res) => res.status(503).json({ error: 'desk dictation is not wired on this server' });

  router.post('/desk-delivery/:id/claim', withErrorHandler('claim desk delivery', (req, res) => {
    if (!deskDictation) { noDesk(res); return; }
    const tab = req.body?.tab;
    if (typeof tab !== 'string' || !tab.trim()) {
      res.status(400).json({ error: 'tab must be a non-empty string' });
      return;
    }
    const result = deskDictation.claim(req.params.id, tab);
    if (result.status === 'ok') { res.json(result.delivery); return; }
    if (result.status === 'claimed') { res.status(409).json({ error: 'another tab already claimed this delivery' }); return; }
    res.status(404).json({ error: 'no pending delivery with that id' });
  }));

  const SETTLE_OUTCOMES = ['sent', 'seeded', 'failed'];
  router.post('/desk-delivery/:id/settle', withErrorHandler('settle desk delivery', (req, res) => {
    if (!deskDictation) { noDesk(res); return; }
    const { outcome, detail } = req.body || {};
    if (!SETTLE_OUTCOMES.includes(outcome)) {
      res.status(400).json({ error: `outcome must be one of: ${SETTLE_OUTCOMES.join(', ')}` });
      return;
    }
    if (!deskDictation.settle(req.params.id, outcome, typeof detail === 'string' ? detail : undefined)) {
      res.status(404).json({ error: 'no claimed delivery with that id' });
      return;
    }
    res.status(204).end();
  }));

  /**
   * Desk TERMINAL shortcuts (docs/plans/2026-10-16-desk-terminal-shortcuts.md),
   * `CONFIG/desk-shortcuts.json`, validated by core/desk-shortcuts.js. Here
   * because the helper they arm is `deskDictation`'s and the dictation chord
   * they must not reuse is this router's voice.json. A collision is refused
   * only while BOTH sides are on, and each writer checks the other: this PUT
   * checks an enabled dictation chord, the voice PUT checks enabled shortcuts.
   * The desk CHAT chord (docs/plans/2026-10-21-desk-chat-hotkey.md) is held to
   * the same rule while `desk.chatEnabled` is on.
   */
  const deskChords = () => {
    const { desk } = readVoiceConfig(configDir);
    return {
      dictationHotkey: desk.enabled ? parseHotkey(desk.hotkey).canonical : null,
      chatHotkey: desk.chatEnabled ? parseHotkey(desk.chatHotkey).canonical : null,
    };
  };
  const presentShortcuts = async () => {
    const chords = deskChords();
    return {
      ...(await readShortcuts(configDir, chords)),
      agents: Object.keys(TERMINAL_AGENTS),
      keys: HOTKEY_KEYS.map(({ name, label, bareSafe }) => ({ name, label, bareSafe })),
      modifiers: MODIFIER_ORDER,
      ...chords,
      status: deskDictation.status(),
    };
  };

  router.get('/desk-shortcuts', withErrorHandler('read desk shortcuts', async (req, res) => {
    if (!deskDictation) { noDesk(res); return; }
    res.json(await presentShortcuts());
  }));

  router.put('/desk-shortcuts', withErrorHandler('write desk shortcuts', async (req, res) => {
    if (!deskDictation) { noDesk(res); return; }
    const body = req.body || {};
    let stored;
    try {
      // The directory is checked here and not in the core validator, which
      // stays pure; the service checks it again at every press.
      for (const row of Array.isArray(body.rows) ? body.rows : []) {
        const dir = typeof row?.path === 'string' ? row.path.trim() : '';
        const ok = dir && await fs.promises.stat(dir).then((s) => s.isDirectory(), () => false);
        if (dir && !ok) throw new ShortcutError(`"${row.label || dir}": ${dir} is not an existing directory`);
      }
      // The headset key is a dictate binding while desk.headsetEnabled is on
      // (the mirror of the voice PUT's check below). A chord that does not
      // parse is left to writeShortcuts, which names the reason.
      if (body.enabled && readVoiceConfig(configDir).desk.headsetEnabled) {
        for (const row of Array.isArray(body.rows) ? body.rows : []) {
          let chord = null;
          try { chord = parseHotkey(row?.chord).canonical; } catch { /* reported by the write */ }
          if (chord === HEADSET_HOTKEY) {
            throw new ShortcutError(`"${row.label || chord}": ${chord} is the headset button while it dictates; turn the headset off or pick another chord`);
          }
        }
      }
      stored = await writeShortcuts(configDir, body, deskChords());
    } catch (err) {
      if (!(err instanceof ShortcutError)) throw err;
      res.status(400).json({ error: err.message });
      return;
    }
    res.json(await presentShortcuts());
    // After the response, guarded, for the reason the voice PUT's onChange is.
    try {
      await deskDictation.reconcileShortcuts(stored);
    } catch (err) {
      console.error('[Voice] desk shortcuts reconcile failed:', err.message);
    }
  }));

  router.get('/', withErrorHandler('read voice config', (req, res) => {
    res.json(present(readVoiceConfig(configDir)));
  }));

  router.put('/', withErrorHandler('write voice config', async (req, res) => {
    const body = req.body || {};
    // SECTIONS are whitelisted here; unknown FIELDS inside a known section are
    // still merged and stored. That is deliberate -- the store preserves unknown
    // keys so an older server cannot delete a newer client's setting -- but it
    // does mean a misspelled field is stored silently rather than rejected.
    // (Verified: PUT {"input":{"vadmode":"auto"}} persists `vadmode`.)
    const patch = {};
    if (body.language !== undefined) patch.language = body.language;
    for (const section of VOICE_SECTIONS) {
      if (body[section] !== undefined) {
        if (typeof body[section] !== 'object' || body[section] === null || Array.isArray(body[section])) {
          res.status(400).json({ error: `${section} must be an object` });
          return;
        }
        patch[section] = body[section];
      }
    }

    // A roster entry must name a workspace that EXISTS. `voice-config.js` can
    // only check the shape -- it is a core module with no access to the
    // workspace registry, the same posture it takes on `wake.listener`. Here
    // the registry is a dependency, so this is where a dead id gets refused
    // instead of becoming a call phrase that cancels every turn it hears.
    if (wsManager && Array.isArray(patch.routing?.agents)) {
      for (const agent of patch.routing.agents) {
        // Keyed on the PRESENCE of an id, which is how the action type reaches
        // here: `voice-config.js` has already refused a route/view row without
        // one and a workspace-less row (dictate, the terminal actions) WITH
        // one, so an absent id at this point means exactly "a row that names
        // no workspace".
        const id = agent && agent.workspaceId;
        // The reserved sentinels (main chat, manager) have no workspace behind
        // them BY DESIGN -- wsManager.get() cannot know them, so checking them
        // here would 400 the legal non-`fw-*` roster ids and make those targets
        // unroutable from the settings UI.
        if (isReservedTarget(id)) continue;
        if (id && !wsManager.get(id)) {
          res.status(400).json({ error: `No workspace with id "${id}"` });
          return;
        }
      }
    }

    // A wake.words key must name a head in the catalog (built-in or installed).
    // voice-config.js is pure and cannot see the directory. Only keys with a
    // non-null value are checked: null deletes a key, and deleting a head that was
    // since uninstalled must stay possible.
    if (patch.wake?.words && typeof patch.wake.words === 'object') {
      const wanted = Object.entries(patch.wake.words).filter(([, v]) => v !== null).map(([k]) => k);
      if (wanted.length) {
        const known = new Set([
          ...BUILTIN_WAKE_HEADS.map((h) => h.id),
          ...(await listInstalledWakeHeads(resolvedWakeHeadsDir)).map((h) => h.id),
        ]);
        const unknown = wanted.find((id) => !known.has(id));
        if (unknown) {
          res.status(400).json({ error: `No wake word head "${unknown}" is installed` });
          return;
        }
      }
    }

    // A desk chat target project must EXIST, for the roster's reason above. A
    // target that does not parse is left to writeVoiceConfig, which names why.
    if (wsManager && patch.desk?.chatTarget !== undefined) {
      let target = null;
      try { target = parseDeskChatTarget(patch.desk.chatTarget); } catch { /* reported by the write */ }
      if (target?.kind === 'workspace' && !wsManager.get(target.workspaceId)) {
        res.status(400).json({ error: `No workspace with id "${target.workspaceId}"` });
        return;
      }
    }

    // No desk key (the chord, the headset button, the chat chord) may take one
    // an ENABLED desk shortcut uses (the mirror of the checks in PUT /desk-shortcuts). A chord that does not parse
    // is left to writeVoiceConfig, which names the reason.
    if (patch.desk) {
      const next = { ...readVoiceConfig(configDir).desk, ...patch.desk };
      let chord = null;
      try { chord = next.enabled ? parseHotkey(next.hotkey).canonical : null; } catch { /* reported by the write */ }
      let chat = null;
      try { chat = next.chatEnabled ? parseHotkey(next.chatHotkey).canonical : null; } catch { /* reported by the write */ }
      // The headset button is a second dictate key, checked the same way.
      const keys = [chord, next.headsetEnabled ? HEADSET_HOTKEY : null, chat].filter(Boolean);
      if (keys.length) {
        const shortcuts = await readShortcuts(configDir);
        for (const key of keys) {
          const owner = shortcuts.enabled && shortcuts.rows.find((r) => r.chord === key);
          if (owner) {
            const fix = key === chord ? 'pick another dictation hotkey'
              : key === chat ? 'pick another chat hotkey' : 'move or disable that shortcut first';
            res.status(400).json({ error: `${key} already opens "${owner.label}" as a desk shortcut; ${fix}` });
            return;
          }
        }
      }
    }

    // Declared out here so the notification below can carry the SAME snapshot
    // the client got. It stays null on a rejected patch, which is what makes
    // "only on success" true by construction rather than by a second check.
    let next = null;
    try {
      next = present(writeVoiceConfig(configDir, patch));
      voiceConfigCache?.invalidate();
      // AFTER the write, so a subscriber's recompute can only ever read the new
      // file; and only on success, so a rejected patch pushes nothing.
      voiceEvents.emit('change');
      res.json(next);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
    // OUTSIDE the try, and after the response has already been sent: the catch
    // above maps ANY throw to a 400 naming the error, so a listener that throws
    // would report the user's patch as rejected when it is already on disk.
    // `onChange` is optional -- other callers build this router without one.
    if (onChange && next) {
      // Guarded, because "after the response" is not far enough: a throw here
      // still unwinds into withErrorHandler, which would answer 500 on a request
      // that has ALREADY been answered (ERR_HTTP_HEADERS_SENT). The save
      // succeeded either way, so a broken listener is a loud log line rather
      // than a corrupted response -- and the guard lives here, once, instead of
      // in each listener.
      try {
        onChange(next);
      } catch (err) {
        console.error('[Voice] onChange listener failed:', err.message);
      }
    }
  }));

  /**
   * Put a dictated transcript on the WINDOWS system clipboard, and -- in
   * 'paste' mode -- press Ctrl+V into whatever window has focus.
   *
   * This route exists because the browser cannot do it. `navigator.clipboard.
   * writeText` is refused while the tab is backgrounded, which is exactly the
   * state the owner dictates in; the server runs on the same PC as the
   * microphone and the target app. See `lib/system-paste.js`.
   *
   * THREE THINGS ARE DELIBERATE HERE:
   *
   * - THE MODE IS READ FROM voice.json PER REQUEST, never from the body. A
   *   request that could name its own mode would be a request that can make
   *   this machine press keys, and the config would be decoration. It is also
   *   read per request rather than captured when the router is built, so
   *   turning the feature off applies to the next utterance instead of the next
   *   restart -- the same rule the capture lane caps follow.
   * - IT FAILS CLOSED (resolveSystemPasteMode). Core defaults the field to
   *   'off', so every voice.json already on disk stays inert; and an absent or
   *   unrecognised value resolves to 'off' as well, because `readVoiceConfig`
   *   does not validate and a hand-edited file must not open the gate.
   * - THE SANITISER RUNS SERVER-SIDE whatever the client sent. Ctrl+V goes to
   *   whatever has focus, which may be a terminal, where a newline EXECUTES the
   *   line. The client cannot be trusted with the guard that prevents command
   *   execution -- and `lib/system-paste.js` runs it AGAIN at the seam that
   *   presses the key, so a future second caller cannot skip it.
   */
  router.post('/system-paste', withErrorHandler('system paste', async (req, res) => {
    const mode = resolveSystemPasteMode(readVoiceConfig(configDir));
    if (mode === 'off') {
      // 409, not 403: nothing is wrong with the caller's credentials, the
      // server's current configuration forbids it -- and the message names the
      // setting, because the owner reading this in a log needs the fix, not the
      // diagnosis.
      res.status(409).json({ error: 'System paste is off. Set routing.systemPaste to "clipboard" or "paste" in Voice settings.' });
      return;
    }

    const text = toTerminalInput(req.body?.text ?? '');
    if (!text) {
      // Refused rather than silently succeeding: an empty write would CLEAR the
      // owner's clipboard, and they would blame the last thing they copied.
      res.status(400).json({ error: 'Nothing to paste: the text was empty after sanitising.' });
      return;
    }

    try {
      const result = await systemPaste(text, { mode });
      // Echoes the text as it ACTUALLY reached the clipboard, not as it was
      // sent, so a client showing a confirmation shows the truth.
      res.json({ ok: true, mode, pasted: result.pasted, text: result.text });
    } catch (err) {
      // 500 with the real message. A silent no-op is the worst outcome for a
      // feature used with the browser out of sight: the owner speaks, looks at
      // the other window, and has nothing to explain the empty screen.
      res.status(500).json({ error: err.message });
    }
  }));

  return router;
}
