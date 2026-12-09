/**
 * Pre-rendered voice cues -- the owner's spoken feedback lines, synthesized once
 * and replayed from disk.
 *
 * WHY RENDER AT ALL, instead of speaking them when they are needed: a cue has to
 * land in roughly the time a beep does. A kokoro round trip delivers it exactly
 * when the user has already started their next sentence, which is worse than
 * silence -- it teaches you to distrust the sound. So everything expensive
 * happens on save and at boot, and the play path only ever reads a file.
 *
 * Several alternative lines per stage are the point: one fixed phrase per event
 * turns into a tone you stop hearing after a day. The client picks one at random
 * per play, which is why the manifest holds a LIST per stage rather than a file.
 *
 * The audio is DATA (`<DATA_ROOT>/CONFIG/voice-cues`, defined in
 * workspace-context.js and seeded by ensure-workspace.js -- the only two places
 * a data path may be defined). It cannot live under the client's public/, which
 * is CODE_ROOT and whose dist/ is rebuilt and gitignored.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { ROUTING_CUE_STAGES } from '../../../core/voice-config.js';
import { resolveServerEngine, DEFAULT_SERVER_ENGINE } from '../../../core/tts-engines.js';

/**
 * Per speech engine, bumped by hand when that engine's model or packaging
 * changes. The engine is part of the version, so switching engine re-renders
 * every cue instead of replaying the other engine's audio.
 *
 * It is IN the cache key, unlike `TTSCache.keyFor` which hashes only
 * text+voice+speed. That cache is per-process and dies with the server; these
 * files outlive it, so without a version in the name an upgraded engine would
 * replay the OLD voice forever and nothing would ever say why.
 *
 * A hand-maintained constant is weaker than reading a version off the worker,
 * and it is used because the kokoro worker does not expose one. If it ever does,
 * read it here instead of bumping this.
 */
export const CUE_ENGINE_VERSIONS = Object.freeze({ kokoro: 'kokoro-1', pocket: 'pocket-1' });

/** The placeholder a cue line may carry, expanded per roster entry. */
const AGENT_PLACEHOLDER = '{agent}';

/** Manifest key for a line that names no agent and is therefore rendered once. */
const AGENTLESS = '*';

export function manifestPath(cuesDir) {
  return path.join(cuesDir, 'manifest.json');
}

/**
 * The on-disk name for one rendered line.
 *
 * The stage and index are in the name for the same reason the hash is: a human
 * looking at this directory should be able to tell what a file is without
 * reading the manifest, and the hash alone is unreadable.
 */
export function cueFileName(stage, index, text, voice, speed, engineVersion) {
  const h = crypto.createHash('sha1');
  h.update(`${text}|${voice}|${speed}|${engineVersion}`);
  return `${stage}-${index}-${h.digest('hex').slice(0, 12)}.wav`;
}

export function readCueManifest(cuesDir) {
  try {
    return JSON.parse(fs.readFileSync(manifestPath(cuesDir), 'utf8'));
  } catch {
    // A missing or unreadable manifest is "no cues rendered", which the client
    // already handles by falling back to the beep. It is not worth failing a
    // boot over a feedback sound.
    return { engineVersion: CUE_ENGINE_VERSIONS[DEFAULT_SERVER_ENGINE], stages: {}, note: 'no manifest' };
  }
}

/**
 * Minimal RIFF/WAVE header for 16-bit mono PCM.
 *
 * The synthesizer hands back raw PCM; the browser's decodeAudioData needs a
 * container. Written here rather than reusing the streaming path because that
 * one is built to push chunks at a live playback worklet, and this is one small
 * complete file.
 */
function wavFromPcm(pcm, sampleRate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);          // PCM chunk size
  header.writeUInt16LE(1, 20);           // format: PCM
  header.writeUInt16LE(1, 22);           // channels: mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate (mono, 16-bit)
  header.writeUInt16LE(2, 32);           // block align
  header.writeUInt16LE(16, 34);          // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/**
 * The speed a cue is rendered at. ONE reader on purpose: cue speed currently
 * follows the reply speed, and whether it should is an open decision with the
 * owner (playing a cue faster in the browser is not pitch-preserving, so it has
 * to be decided at render time). That decision must stay a one-line change.
 */
export function cueSpeed(config) {
  return cueTarget(config).speed ?? 1.0;
}

/** The voice a cue is rendered in. One reader, for the same reason as cueSpeed. */
export function cueVoice(config) {
  return cueTarget(config).voice;
}

/**
 * The engine, voice and speed a cue is rendered with: the SAME answer a reply
 * gets (core/tts-engines.js#resolveServerEngine), so a cue is never spoken by an
 * engine the owner did not choose. An absent backend is the default engine, as
 * readVoiceConfig reads it. On pocket the speed is 1.0 by construction (it has
 * no speed control), so a render never asks it for one.
 */
export function cueTarget(config) {
  // Cue lines are English and their file names carry no language, so 'auto'
  // renders them in English rather than in whatever the last reply was.
  const language = config.language === 'auto' ? 'en-US' : config.language;
  return resolveServerEngine({ backend: DEFAULT_SERVER_ENGINE, ...config.output }, language);
}

/** Refused by the renderer, answered 400 by the route: a phrase not in the roster. */
export class UnknownCueAgentError extends Error {
  constructor(phrase) {
    super(`"${phrase}" is not a voice roster phrase`);
    this.name = 'UnknownCueAgentError';
  }
}

const DISABLED_NOTE = 'TTS output is disabled; cues fall back to the beep';

const ABORTED = Object.freeze({ aborted: true, rendered: 0, deleted: 0, failed: 0 });

/**
 * Every line that CAN exist for this config, as
 * `{ stage, index, agentKey, templated, text, file }`.
 *
 * A line WITHOUT the placeholder is expanded once, not once per agent: it cannot
 * differ between agents, so rendering N identical files would make every roster
 * edit rebuild audio that is the same either way.
 *
 * A line WITH it is planned for every agent but rendered only on demand (see
 * renderAgentCues): the plan is what decides which files on disk are still
 * valid, so it has to name them all.
 */
function plan(config) {
  const routing = config.routing || {};
  const cues = routing.cues || {};
  const agents = Array.isArray(routing.agents) ? routing.agents : [];
  const voice = cueVoice(config);
  const speed = cueSpeed(config);
  const engineVersion = CUE_ENGINE_VERSIONS[cueTarget(config).engine];

  const out = [];
  for (const stage of ROUTING_CUE_STAGES) {
    const lines = Array.isArray(cues[stage]) ? cues[stage] : [];
    lines.forEach((line, index) => {
      const templated = line.includes(AGENT_PLACEHOLDER);
      const targets = templated
        ? agents.map((a) => ({ key: a.phrase, text: line.split(AGENT_PLACEHOLDER).join(a.phrase) }))
        : [{ key: AGENTLESS, text: line }];
      for (const t of targets) {
        out.push({
          stage,
          index,
          agentKey: t.key,
          templated,
          text: t.text,
          file: cueFileName(stage, index, t.text, voice, speed, engineVersion),
        });
      }
    });
  }
  return { entries: out, voice, speed, engineVersion };
}

/**
 * The manifest stages: every planned entry whose file is ON DISK. Built from the
 * disk rather than from what this call rendered, so an agent cue rendered on
 * demand earlier stays indexed through any later reconcile that still plans it.
 */
function indexStages(entries, cuesDir) {
  const stages = {};
  for (const stage of ROUTING_CUE_STAGES) stages[stage] = {};
  for (const e of entries) {
    if (!fs.existsSync(path.join(cuesDir, e.file))) continue;
    (stages[e.stage][e.agentKey] ||= []).push(e.file);
  }
  return stages;
}

function isAbort(err, signal) {
  return Boolean(signal?.aborted) || err?.name === 'AbortError';
}

/**
 * Synthesize whichever of `entries` is missing on disk.
 *
 * EVERY synthesis is `priority: 'background'` with the caller's signal. Measured
 * 2026-10-08: cue renders shared the ONE kokoro worker with live replies, FIFO,
 * so a reply sentence waited behind every queued cue -- the audible pause -- and
 * the 30 s watchdog killed live calls for time spent in that queue. Background
 * jobs never delay live speech, and an aborted one never reaches a worker.
 */
async function renderMissing(entries, { cuesDir, ttsService, voice, speed, signal }) {
  let rendered = 0;
  const failures = [];
  const missing = entries.filter((e) => !fs.existsSync(path.join(cuesDir, e.file)));

  // THE POOL IS LAZY AND COLD HERE. `synthesize` throws "TTS service not ready"
  // until something has started it, and the thing that normally does is a
  // browser asking to speak -- which has not happened at boot, and need not have
  // happened when settings are saved. Both reconcile call sites therefore ran
  // against a cold pool and EVERY line failed; the whole spoken-cue feature
  // rendered nothing on a fresh server, found by an e2e run.
  //
  // Started ONLY when something actually has to be synthesized. Warming kokoro
  // forks a large worker pool, and index.js deliberately avoids unconditional
  // warms for that reason -- paying it to discover every file is already on disk
  // would make an ordinary restart expensive.
  if (missing.length > 0 && typeof ttsService.start === 'function') {
    try {
      await ttsService.start(voice);
    } catch (err) {
      // Reported through the same note as a line failure, not thrown: a cue is
      // a feedback sound, and the client already falls back to the beep.
      failures.push({ stage: 'pool', error: err?.message || String(err) });
    }
  }

  for (const entry of missing) {
    if (signal?.aborted) return { aborted: true, rendered, failures };
    try {
      const result = await ttsService.synthesize(entry.text, { voice, speed, priority: 'background', signal });
      fs.writeFileSync(path.join(cuesDir, entry.file), wavFromPcm(result.audio, result.sampleRate));
      rendered += 1;
    } catch (err) {
      if (isAbort(err, signal)) return { aborted: true, rendered, failures };
      // ONE line failing must not cost the other four. The file is simply
      // absent, its stage is short one alternative, and if a stage ends up
      // empty the client beeps instead. Aborting here would mean a single
      // flaky worker call silently disabled every spoken cue.
      // The failure is RECORDED, not swallowed: reconcileCues resolves on
      // per-line failures by design, so a manifest note and logCueResult are
      // the only places a total failure can ever surface.
      failures.push({ stage: entry.stage, error: err?.message || String(err) });
    }
  }
  return { aborted: false, rendered, failures };
}

/**
 * Bring `cuesDir` into step with the config: render the AGENTLESS lines that
 * are missing, delete every file the config no longer plans, and write the
 * manifest.
 *
 * Templated (`{agent}`) lines are NOT rendered here. Measured 2026-10-08: with
 * 48 roster agents one render was 258 files, and since speed and voice are in
 * every file name, any speed change made all 258 "missing" at once. They are
 * rendered per agent the first time that agent's cue is asked for
 * (renderAgentCues); ones already rendered at the current text, voice and speed
 * are KEPT and indexed here, and ones that no longer match are deleted.
 *
 * `signal` aborts it. An aborted reconcile deletes NOTHING and writes NO
 * manifest: it was superseded by a newer config, and its partial view of the
 * disk must not overwrite what the newer one is about to write.
 *
 * Run only through createCueRenderer -- NEVER from a play path, and never as a
 * second concurrent writer of the manifest.
 */
export async function reconcileCues(config, { cuesDir, ttsService, signal, onManifestWritten } = {}) {
  fs.mkdirSync(cuesDir, { recursive: true });
  if (signal?.aborted) return ABORTED;

  // The TTS gate. With output off there is no voice to render in, and the client
  // falls back to the beep -- but it has to be TOLD that, or an empty manifest
  // reads as "the owner configured no cues" and the fallback looks like a bug.
  if (!config.output?.enabled || !ttsService) {
    const stages = {};
    for (const stage of ROUTING_CUE_STAGES) stages[stage] = {};
    writeManifest(cuesDir, { stages, note: DISABLED_NOTE });
    onManifestWritten?.();
    return { rendered: 0, deleted: 0, failed: 0 };
  }

  const { entries, voice, speed, engineVersion } = plan(config);
  const eager = entries.filter((e) => !e.templated);
  const run = await renderMissing(eager, { cuesDir, ttsService, voice, speed, signal });
  if (run.aborted || signal?.aborted) {
    return { aborted: true, rendered: run.rendered, deleted: 0, failed: run.failures.length };
  }
  const { rendered, failures } = run;

  // Orphans: a line the owner deleted, a renamed agent, a speed or voice change,
  // an engine-version bump. Left in place they accumulate forever in a directory
  // nobody looks at. `wanted` is the WHOLE plan, rendered or not, so an agent cue
  // rendered on demand survives every reconcile that still plans it.
  const wanted = new Set(entries.map((e) => e.file));
  let deleted = 0;
  for (const name of fs.readdirSync(cuesDir)) {
    if (!name.endsWith('.wav') || wanted.has(name)) continue;
    fs.unlinkSync(path.join(cuesDir, name));
    deleted += 1;
  }

  // A failed render must SAY SO. Zero files and no note is indistinguishable
  // from "the owner configured no cues", and that is exactly how a dead TTS
  // pool hid for a whole session: rendered/deleted/failed came back 0 0 5 and
  // nothing read `failed`. The note names how many, which stages, and what the
  // synthesizer said, so the cue editor can show WHY three typed lines were
  // silent instead of a bare beep.
  writeManifest(cuesDir, { stages: indexStages(entries, cuesDir), note: failureNote(failures), engineVersion });
  onManifestWritten?.();
  return { rendered, deleted, failed: failures.length, failedStages: failedStagesOf(failures) };
}

/**
 * Render ONE agent's templated lines, then re-index the manifest and return it.
 *
 * Asked for by the client the first time it has to play a cue for an agent with
 * no lines rendered (`POST /api/voice/cues/agent`). Until it lands that play is
 * the stage's agentless line or the beep, exactly as a missing cue always was.
 * Rendering it here instead of on save is what turns a speed change from 258
 * syntheses into the ~11 agentless ones.
 *
 * Keeps the previous manifest's failure note: that note describes the last
 * reconcile's agentless lines, which this call does not touch. A stale
 * "disabled" note is the exception and is dropped, because this call only
 * renders while output is on.
 */
export async function renderAgentCues(config, phrase, { cuesDir, ttsService, signal, onManifestWritten } = {}) {
  fs.mkdirSync(cuesDir, { recursive: true });
  if (!config.output?.enabled || !ttsService) {
    return { manifest: readCueManifest(cuesDir), rendered: 0, failed: 0 };
  }
  const { entries, voice, speed, engineVersion } = plan(config);
  const mine = entries.filter((e) => e.templated && e.agentKey === phrase);
  const run = await renderMissing(mine, { cuesDir, ttsService, voice, speed, signal });
  if (run.aborted) {
    return { aborted: true, manifest: readCueManifest(cuesDir), rendered: run.rendered, failed: run.failures.length };
  }
  const previous = readCueManifest(cuesDir).note;
  const note = previous && previous !== DISABLED_NOTE && previous !== 'no manifest' ? previous : '';
  writeManifest(cuesDir, { stages: indexStages(entries, cuesDir), note, engineVersion });
  onManifestWritten?.();
  return {
    manifest: readCueManifest(cuesDir),
    rendered: run.rendered,
    failed: run.failures.length,
    failedStages: failedStagesOf(run.failures),
  };
}

/**
 * The ONE owner of all cue work and every manifest write.
 *
 * WHY ONE OBJECT: measured 2026-10-08, every `PUT /api/voice` started its own
 * full reconcile and nothing superseded the previous one, so two speeds were
 * rendering at once (the cue dir grew 228 -> 318 files in 8 minutes) into the
 * single kokoro worker live replies use. Here:
 *
 * - every job runs on ONE serial chain, so two writers can never interleave on
 *   the manifest;
 * - `request(config)` is DEBOUNCED (a settings panel saves on every slider
 *   tick), and it aborts the in-flight reconcile IMMEDIATELY, not when the
 *   debounce fires -- the worker should stop rendering a config the owner has
 *   already moved away from;
 * - `reconcileNow(config)` is the same reconcile with no debounce (boot);
 * - `ensureAgent(phrase)` renders one agent's templated lines, deduped while in
 *   flight. It is NOT aborted by a newer config: it is a handful of files the
 *   client is waiting on, and a stale one is deleted by the next reconcile.
 *
 * `events` emits 'change' after EVERY manifest write (reconcile and agent
 * render), from the one place that writes it. The `voice-cues` stream topic
 * watches it: pages cache the manifest forever, so a page that is not told the
 * files were replaced keeps naming deleted ones (beep plus a warning toast).
 * An event, not a file watcher: this renderer is the only writer.
 *
 * Results go through logCueResult HERE, once, because reconcileCues resolves on
 * per-line failures and a call site that does not look at the result cannot
 * report it.
 */
export function createCueRenderer({ cuesDir, ttsService, readConfig, debounceMs = 2000, log = console.error }) {
  let tail = Promise.resolve();
  let timer = null;
  let pending = null;
  let reconcileController = null;
  const agentJobs = new Map();
  const events = new EventEmitter();
  const onManifestWritten = () => events.emit('change');

  function enqueue(fn) {
    const controller = new AbortController();
    const promise = tail.then(() => fn(controller.signal));
    tail = promise.catch(() => {});
    return { controller, promise };
  }

  function reconcileNow(config) {
    reconcileController?.abort();
    const { controller, promise } = enqueue((signal) => reconcileCues(config, { cuesDir, ttsService, signal, onManifestWritten }));
    reconcileController = controller;
    return promise.then(
      (result) => {
        if (!result.aborted) logCueResult('[Voice] cue reconcile', result, log);
        return result;
      },
      (err) => {
        // A cue is a feedback sound; a crashed reconcile is a loud log line and
        // the client keeps falling back to the beep.
        log(`[Voice] cue reconcile failed: ${err.message}`);
        return { rendered: 0, deleted: 0, failed: 0, error: err.message };
      },
    );
  }

  function request(config) {
    pending = config;
    reconcileController?.abort();
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const next = pending;
      pending = null;
      reconcileNow(next);
    }, debounceMs);
    timer.unref?.();
  }

  function ensureAgent(phrase) {
    const inFlight = agentJobs.get(phrase);
    if (inFlight) return inFlight;
    const agents = readConfig().routing?.agents;
    if (!Array.isArray(agents) || !agents.some((a) => a?.phrase === phrase)) {
      return Promise.reject(new UnknownCueAgentError(phrase));
    }
    // Config read when the job RUNS, not when it was asked for: it may have
    // waited behind a reconcile for a newer one.
    const job = enqueue((signal) => renderAgentCues(readConfig(), phrase, { cuesDir, ttsService, signal, onManifestWritten })).promise
      .then((result) => {
        logCueResult(`[Voice] cue render for "${phrase}"`, result, log);
        return result.manifest;
      })
      .finally(() => agentJobs.delete(phrase));
    agentJobs.set(phrase, job);
    return job;
  }

  /** Resolves once no debounce is pending and the chain has drained. For tests. */
  async function idle() {
    for (;;) {
      if (timer) {
        await new Promise((r) => setTimeout(r, Math.max(5, Math.min(debounceMs, 50))));
        continue;
      }
      const seen = tail;
      await seen;
      if (seen === tail && !timer) return;
    }
  }

  return { request, reconcileNow, ensureAgent, idle, events };
}

function failedStagesOf(failures) {
  return [...new Set(failures.map((f) => f.stage))];
}

function failureNote(failures) {
  if (failures.length === 0) return '';
  return `${failures.length} cue line(s) failed to render (${failedStagesOf(failures).join(', ')}); `
    + `the rendered ones play and the missing ones fall back to the beep. `
    + `First error: ${failures[0].error}`;
}

/**
 * The call-site half of the failure surface: reconcileCues RESOLVES on
 * per-line failures (one bad line must not cost the other four), so a caller's
 * .catch() never sees them. createCueRenderer routes every result through
 * here, so a render that lost lines is a loud log line instead of a silent
 * manifest. index.js reaching cues only through the renderer is pinned by
 * test/voice-cue-render.test.js.
 */
export function logCueResult(prefix, result, log = console.error) {
  if (!result || !(result.failed > 0)) return;
  const stages = Array.isArray(result.failedStages) && result.failedStages.length > 0
    ? ` (${result.failedStages.join(', ')})`
    : '';
  log(`${prefix}: ${result.failed} cue line(s) failed to render${stages}; they fall back to the beep`);
}

/**
 * @param {string} cuesDir
 * @param {{ stages: object, note?: string, engineVersion?: string }} manifest
 */
function writeManifest(cuesDir, { stages, note = '', engineVersion = CUE_ENGINE_VERSIONS[DEFAULT_SERVER_ENGINE] }) {
  const manifest = { engineVersion, stages };
  if (note) manifest.note = note;
  fs.writeFileSync(manifestPath(cuesDir), `${JSON.stringify(manifest, null, 2)}\n`);
}
