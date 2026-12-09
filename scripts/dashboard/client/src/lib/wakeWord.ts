/**
 * "Hey Phoenix" wake-word detector -- the openWakeWord 3-stage ONNX pipeline
 * (melspectrogram -> speech embedding -> wake head), hand-rolled on
 * onnxruntime-web. Runs entirely in the browser so raw audio never leaves the
 * machine until the wake word fires (design doc B1). Mirrors smartTurn.ts:
 * a pure detector whose ONNX stages are injectable seams, plus a loader that
 * wires the real self-hosted models.
 *
 * Verified pipeline constants (openWakeWord utils.py + hey-buddy JS, checked
 * 2026-07-18; see docs/plans/2026-07-17-voice-streaming-and-hey-phoenix.md
 * section 5.3):
 *   - Audio: 16 kHz mono, consumed in 1280-sample (80 ms) chunks.
 *   - mel model input: the chunk PLUS 480 samples (160*3) of left context,
 *     scaled from [-1,1] into int16 range (x32768) -- LOAD-BEARING: openWakeWord
 *     feeds the mel model int16-range floats; unscaled [-1,1] gives garbage
 *     scores. Output is 32 mel bins/frame; each value is transformed by x/10+2.
 *   - embedding model input: the last 76 mel frames as [1,76,32,1] -> one 96-dim
 *     embedding per chunk.
 *   - wake head input: the last 16 embeddings as [1,16,96] -> a single sigmoid
 *     score in [0,1]. Default fire threshold 0.5.
 *
 * Model I/O names are read from each session (inputNames[0]/outputNames[0])
 * rather than hard-coded, and output dims are asserted on first use, because
 * these constants were verified by reading the models' code, not by executing
 * them (fail fast if a downloaded model's shape differs).
 */

import { loadOrt } from './ortRuntime';

const SAMPLE_RATE = 16000;
const CONTEXT_SAMPLES = 480; // 160 * 3 samples of left context for the mel model
const MEL_BINS = 32;
const WINDOW_FRAMES = 76; // mel frames per embedding window
const EMBED_DIM = 96;
const WAKE_CONTEXT = 16; // embeddings stacked for the wake head
const INT16_SCALE = 32768;
const MEL_TRANSFORM_DIV = 10;
const MEL_TRANSFORM_ADD = 2;
const SAMPLES_PER_MS = SAMPLE_RATE / 1000; // 16

/** One wake head: a [16 * 96] feature -> a [>=1] tensor whose first value is the score. */
export type WakeHeadStage = (feat16x96: Float32Array) => Promise<Float32Array>;

/**
 * The ONNX stages, abstracted so tests can stub them without real models. mel
 * and embedding are SHARED: they run once per chunk however many wake heads
 * listen, because only the head (the last, smallest model) is word-specific.
 */
export interface WakeWordStages {
  /** mel: int16-range audio (arbitrary length) -> flat [frames * 32] pre-transform mel. */
  mel: (audioInt16Range: Float32Array) => Promise<Float32Array>;
  /** embedding: a [76 * 32] window -> a [96] embedding. */
  embed: (window76x32: Float32Array) => Promise<Float32Array>;
  /** wake heads by id (`hey_jarvis`, a trained head's id), each scoring the same feature. */
  heads: Record<string, WakeHeadStage>;
}

/** One listening wake head and the bar it must reach. */
export interface WakeHeadConfig {
  /** The head's id; must be a key of WakeWordStages.heads. */
  id: string;
  /** Fire when this head's score is >= this, in [0,1]. openWakeWord default 0.5. */
  threshold: number;
}

export interface WakeWordConfig {
  /** The heads to score, in order (ties go to the earlier one). At least one. */
  heads: WakeHeadConfig[];
  /** Minimum gap between fires of ONE head (ms). Debounces one utterance into a single wake. */
  refractoryMs: number;
  /** Samples per processing chunk. openWakeWord uses 1280 (80 ms @ 16 kHz). */
  chunkSamples: number;
}

export interface WakeResult {
  /**
   * The wake score in [0,1] -- the MAX over every head for openWakeWord -- or
   * null while still accumulating the first 76 mel frames.
   */
  score: number | null;
  /** True on the chunk where a head crossed its threshold outside its own refractory window. */
  fired: boolean;
  /** The id of the head that fired (openWakeWord); set only when fired. */
  head?: string;
  /** The phrase (keyword label) that fired, from detectors that know it (sherpa). */
  phrase?: string;
}

export interface WakeWordDetector {
  /**
   * 'score': a continuous score in [0,1] (openWakeWord); a caller may hold it to
   * a higher bar than the detector's own threshold. 'hit': a keyword spotter that
   * only says fired / not fired (sherpa, lib/sherpaWake.ts); its score is 1 or 0.
   */
  readonly kind: 'score' | 'hit';
  /** Feed arbitrary-length 16 kHz mono PCM ([-1,1]); processes on chunk boundaries. */
  feed: (audio: Float32Array) => Promise<WakeResult>;
  /** Clear all rolling state (call when (re)starting wake listening). */
  reset: () => void;
}

function concat(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * Build a wake-word detector over injectable ONNX stages. Pure logic (chunking,
 * scaling, mel-frame accumulation, windowing, thresholding, refractory) with no
 * onnxruntime dependency -- see loadWakeWordDetector for the real wiring.
 */
export function createWakeWordDetector(stages: WakeWordStages, config: WakeWordConfig): WakeWordDetector {
  const { heads, refractoryMs, chunkSamples } = config;
  if (!(chunkSamples > CONTEXT_SAMPLES)) {
    throw new Error(`wake word: chunkSamples (${chunkSamples}) must exceed the ${CONTEXT_SAMPLES}-sample context`);
  }
  if (heads.length === 0) throw new Error('wake word: the detector needs at least one head');
  const seen = new Set<string>();
  for (const { id } of heads) {
    if (seen.has(id)) throw new Error(`wake word: head "${id}" is configured twice`);
    seen.add(id);
    if (!Object.hasOwn(stages.heads, id)) throw new Error(`wake word: no model is loaded for wake head "${id}"`);
  }
  const refractorySamples = Math.max(0, refractoryMs) * SAMPLES_PER_MS;
  const freshRefractory = () => heads.map(() => Number.POSITIVE_INFINITY); // allow each head's first fire

  // Rolling state. Annotated wide (ArrayBufferLike) so .slice()/.subarray()
  // results assign back cleanly under the TS 5.7 typed-array generics.
  let inputBuf: Float32Array = new Float32Array(0); // sub-chunk accumulator
  let rawTail: Float32Array = new Float32Array(CONTEXT_SAMPLES); // last 480 raw samples (left context)
  let melFrames: Float32Array = new Float32Array(0); // last <=76 frames, flat [n * 32], post-transform
  let embHistory: Float32Array[] = Array.from({ length: WAKE_CONTEXT }, () => new Float32Array(EMBED_DIM));
  let samplesSinceFire = freshRefractory(); // per head, index-aligned with `heads`

  function reset(): void {
    inputBuf = new Float32Array(0);
    rawTail = new Float32Array(CONTEXT_SAMPLES);
    melFrames = new Float32Array(0);
    embHistory = Array.from({ length: WAKE_CONTEXT }, () => new Float32Array(EMBED_DIM));
    samplesSinceFire = freshRefractory();
  }

  async function processChunk(chunk: Float32Array): Promise<WakeResult> {
    for (let h = 0; h < heads.length; h++) samplesSinceFire[h] += chunkSamples;

    // Prepend the left context, scale [-1,1] -> int16 range for the mel model.
    const withContext = concat(rawTail, chunk);
    const scaled = new Float32Array(withContext.length);
    for (let i = 0; i < withContext.length; i++) scaled[i] = withContext[i] * INT16_SCALE;
    rawTail = chunk.slice(chunk.length - CONTEXT_SAMPLES);

    const melOut = await stages.mel(scaled);
    if (melOut.length === 0 || melOut.length % MEL_BINS !== 0) {
      throw new Error(`wake word: mel model returned ${melOut.length} values, not a multiple of ${MEL_BINS} bins`);
    }

    // Transform (x/10 + 2) and append the new frames, keeping only the last 76.
    const transformed = new Float32Array(melOut.length);
    for (let i = 0; i < melOut.length; i++) transformed[i] = melOut[i] / MEL_TRANSFORM_DIV + MEL_TRANSFORM_ADD;
    const combined = concat(melFrames, transformed);
    const keep = WINDOW_FRAMES * MEL_BINS;
    melFrames = combined.length > keep ? combined.slice(combined.length - keep) : combined;

    if (melFrames.length < keep) {
      return { score: null, fired: false }; // still warming up
    }

    const embedding = await stages.embed(melFrames);
    if (embedding.length !== EMBED_DIM) {
      throw new Error(`wake word: embedding model returned ${embedding.length} values, expected ${EMBED_DIM}`);
    }
    embHistory.shift();
    embHistory.push(Float32Array.from(embedding));

    const feat = new Float32Array(WAKE_CONTEXT * EMBED_DIM);
    for (let i = 0; i < WAKE_CONTEXT; i++) feat.set(embHistory[i], i * EMBED_DIM);
    // Every head scores the SAME feature; one head's output is checked by name.
    const outs = await Promise.all(heads.map(({ id }) => stages.heads[id](feat)));
    let score = Number.NEGATIVE_INFINITY;
    let winner = -1;
    for (let h = 0; h < heads.length; h++) {
      if (outs[h].length < 1) throw new Error(`wake word: wake head "${heads[h].id}" returned an empty output`);
      const s = outs[h][0];
      if (s > score) score = s;
      // The highest-scoring head over ITS bar and outside ITS refractory; ties go to the earlier head.
      if (s >= heads[h].threshold && samplesSinceFire[h] >= refractorySamples && (winner < 0 || s > outs[winner][0])) {
        winner = h;
      }
    }
    if (winner < 0) return { score, fired: false };
    samplesSinceFire[winner] = 0; // only the head that fired starts its refractory
    return { score, fired: true, head: heads[winner].id };
  }

  async function feedImpl(audio: Float32Array): Promise<WakeResult> {
    inputBuf = inputBuf.length === 0 ? audio.slice() : concat(inputBuf, audio);

    // One feed may span several chunks. The score is the LAST scored chunk's;
    // the fire, if several chunks fired, is the highest-scoring one (earliest on a tie).
    let fire: { head: string; score: number } | null = null;
    let lastScore: number | null = null;
    let offset = 0;
    while (inputBuf.length - offset >= chunkSamples) {
      const chunk = inputBuf.subarray(offset, offset + chunkSamples);
      const r = await processChunk(chunk);
      if (r.score !== null) lastScore = r.score;
      if (r.fired && r.head !== undefined && r.score !== null && (fire === null || r.score > fire.score)) {
        fire = { head: r.head, score: r.score };
      }
      offset += chunkSamples;
    }
    inputBuf = offset > 0 ? inputBuf.slice(offset) : inputBuf;

    return fire ? { score: lastScore, fired: true, head: fire.head } : { score: lastScore, fired: false };
  }

  // Serialize overlapping feeds: an always-on caller emits PCM continuously and
  // each feed awaits three ONNX runs, so calls WILL overlap. Chaining keeps the
  // rolling state (inputBuf, mel/embedding buffers) mutated in order; one
  // failing call must not poison the chain for the next.
  let chain: Promise<unknown> = Promise.resolve();
  function feed(audio: Float32Array): Promise<WakeResult> {
    const run = chain.then(() => feedImpl(audio));
    chain = run.catch(() => {});
    return run;
  }

  return { kind: 'score', feed, reset };
}

export interface WakeWordModelUrls {
  mel: string;
  embedding: string;
  /** One model URL per wake head id. At least one. */
  heads: Record<string, string>;
}

/**
 * Build the real ONNX stages (mel, embedding, one session per wake head) on
 * onnxruntime-web. A head that fails to load rejects naming its id. Runs INSIDE the wake
 * worker (workers/wakeword.worker.ts), never on the main thread -- see
 * loadWakeWordDetector. loadOrt applies the one shared configuration
 * (single-threaded, self-hosted /ort/, proxy off) to the worker's own instance.
 * Reads each model's input/output names off the session rather than
 * hard-coding them.
 */
export async function createOrtStages(urls: WakeWordModelUrls): Promise<WakeWordStages> {
  const headIds = Object.keys(urls.heads);
  if (headIds.length === 0) throw new Error('wake word: at least one head model URL is required');
  const ort = await loadOrt();
  const opts = { executionProviders: ['wasm'] as const };
  const open = (url: string, label: string) =>
    ort.InferenceSession.create(url, opts).catch((err: unknown) => {
      throw new Error(`wake word: ${label} model failed to load (${url}): ${errorMessage(err)}`);
    });
  const headLabel = (id: string) => `wake head "${id}"`;
  const [melS, embS, ...headS] = await Promise.all([
    open(urls.mel, 'melspectrogram'),
    open(urls.embedding, 'embedding'),
    ...headIds.map((id) => open(urls.heads[id], headLabel(id))),
  ]);

  // Fail loud with the stage name if a model's expected output tensor is
  // missing (a swapped/corrupt model), instead of a bare TypeError on .data.
  const pick = (out: Record<string, { data: unknown }>, name: string, label: string): Float32Array => {
    const tensor = out[name];
    if (!tensor) throw new Error(`wake word: ${label} model produced no "${name}" output`);
    return tensor.data as Float32Array;
  };

  return {
    mel: async (audio) => {
      const t = new ort.Tensor('float32', audio, [1, audio.length]);
      const out = await melS.run({ [melS.inputNames[0]]: t });
      return pick(out, melS.outputNames[0], 'melspectrogram');
    },
    embed: async (window) => {
      const t = new ort.Tensor('float32', window, [1, WINDOW_FRAMES, MEL_BINS, 1]);
      const out = await embS.run({ [embS.inputNames[0]]: t });
      return pick(out, embS.outputNames[0], 'embedding');
    },
    heads: Object.fromEntries(headIds.map((id, i): [string, WakeHeadStage] => {
      const s = headS[i];
      return [id, async (feat) => {
        const t = new ort.Tensor('float32', feat, [1, WAKE_CONTEXT, EMBED_DIM]);
        const out = await s.run({ [s.inputNames[0]]: t });
        return pick(out, s.outputNames[0], headLabel(id));
      }];
    })),
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------------------------------------------------------------------------
// Wake inference in a dedicated Web Worker.
//
// WHY (measured 2026-10-09, CONFIG/voice-trace.log `turn vad fed/done`): once
// the detector also ran during capture (rewake), the three wake models (mel,
// embedding, wake head per 80 ms chunk) and the Silero VAD shared the main
// thread's single onnxruntime WASM instance, and the VAD fell to ~0.79x
// realtime -- 4-8 s behind at turn close. Threads inside one instance are not
// an option (iOS refuses the shared-memory threaded wasm, see ortRuntime.ts),
// so wake inference gets its OWN single-threaded instance on its own thread.
// Only the stages cross; chunking, windows, scoring, refractory and
// threshold stay in createWakeWordDetector on the main thread.
// ---------------------------------------------------------------------------

/** A stage the worker runs: 'wake' is per head, so a 'wake' run names its head. */
export type WakeStageName = 'mel' | 'embed' | 'wake';

export type WakeWorkerRequest =
  | { type: 'load'; urls: WakeWordModelUrls }
  | { type: 'run'; id: number; stage: 'mel' | 'embed'; input: Float32Array }
  | { type: 'run'; id: number; stage: 'wake'; head: string; input: Float32Array };

export type WakeWorkerResponse =
  | { type: 'loaded' }
  | { type: 'load-error'; message: string }
  | { type: 'result'; id: number; output: Float32Array }
  | { type: 'error'; id: number; message: string };

/** The slice of the Worker API the proxy uses (a real Worker satisfies it). */
export interface WakeWorkerPort {
  postMessage(message: unknown, transfer: Transferable[]): void;
  onmessage: ((e: MessageEvent) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  terminate(): void;
}

/**
 * Worker side: answer `load` by building the stages, and each `run` with that
 * stage's output (transferred). Errors go back as messages carrying the text,
 * so the main thread rejects the matching call loudly.
 */
export function serveWakeWordStages(
  scope: { postMessage(message: unknown, transfer: Transferable[]): void },
  loadStages: (urls: WakeWordModelUrls) => Promise<WakeWordStages>,
): (e: MessageEvent<WakeWorkerRequest>) => void {
  let stages: WakeWordStages | null = null;
  const reply = (msg: WakeWorkerResponse, transfer: Transferable[] = []) => scope.postMessage(msg, transfer);

  return (e) => {
    const req = e.data;
    if (req.type === 'load') {
      loadStages(req.urls).then(
        (s) => { stages = s; reply({ type: 'loaded' }); },
        (err: unknown) => reply({ type: 'load-error', message: errorMessage(err) }),
      );
      return;
    }
    const { id, input } = req;
    if (!stages) {
      reply({ type: 'error', id, message: 'models are not loaded' });
      return;
    }
    let run: (input: Float32Array) => Promise<Float32Array>;
    if (req.stage === 'wake') {
      if (!Object.hasOwn(stages.heads, req.head)) {
        reply({ type: 'error', id, message: `no wake head "${req.head}" is loaded` });
        return;
      }
      run = stages.heads[req.head];
    } else {
      run = stages[req.stage];
    }
    run(input).then(
      // Copy before transferring: an ort output need not own its whole buffer.
      (out) => { const output = out.slice(); reply({ type: 'result', id, output }, [output.buffer]); },
      (err: unknown) => reply({ type: 'error', id, message: errorMessage(err) }),
    );
  };
}

/**
 * Main-thread side: stages whose calls are postMessage round trips matched by
 * request id. Each call transfers a COPY of its input, because the detector
 * keeps some inputs as rolling state (melFrames goes straight to embed) and a
 * transferred buffer is detached. A worker crash rejects every pending call
 * with its stage name (a head's id for a wake head), terminates the worker, and
 * makes every later call reject at once -- it never hangs and never falls back
 * to the main thread.
 * @param headIds the wake heads the worker loaded; one proxy stage per id.
 */
export function createWorkerStages(
  port: WakeWorkerPort,
  headIds: readonly string[],
  onDead: () => void = () => {},
): WakeWordStages {
  return workerStagesHandle(port, headIds, onDead).stages;
}

/**
 * The proxy stages plus `retire()`: this worker's head set was SUPERSEDED.
 * Retiring refuses every new call at once (named, never a hang) and terminates
 * the worker as soon as no call is in flight -- immediately when idle, else
 * when the last answer arrives, so a detector mid-feed finishes its frame.
 */
function workerStagesHandle(
  port: WakeWorkerPort,
  headIds: readonly string[],
  onDead: () => void,
): { stages: WakeWordStages; retire: () => void } {
  /** `label` names the stage in errors: 'mel', 'embed', or 'wake head "<id>"'. */
  const pending = new Map<number, { label: string; resolve: (v: Float32Array) => void; reject: (e: Error) => void }>();
  let nextId = 1;
  let dead: string | null = null;
  let retired = false;
  let terminated = false;
  const terminate = () => {
    if (terminated) return;
    terminated = true;
    port.terminate();
  };

  const fail = (label: string, message: string) =>
    new Error(`wake word: ${label} stage failed in the wake worker: ${message}`);

  port.onmessage = (e: MessageEvent) => {
    const msg = e.data as WakeWorkerResponse;
    if (msg.type !== 'result' && msg.type !== 'error') return;
    const call = pending.get(msg.id);
    if (!call) return;
    pending.delete(msg.id);
    if (msg.type === 'result') call.resolve(msg.output);
    else call.reject(fail(call.label, msg.message));
    if (retired && pending.size === 0) terminate();
  };
  port.onerror = (e: ErrorEvent) => {
    const reason = e.message || 'worker error';
    dead = reason;
    terminate();
    onDead();
    for (const p of pending.values()) p.reject(fail(p.label, reason));
    pending.clear();
  };

  const retire = () => {
    retired = true;
    if (pending.size === 0) terminate();
  };

  const call = (label: string, request: (id: number, input: Float32Array) => WakeWorkerRequest) =>
    (input: Float32Array): Promise<Float32Array> => {
      if (dead !== null) return Promise.reject(fail(label, dead));
      if (retired) {
        return Promise.reject(new Error(
          `wake word: ${label} stage refused: the wake worker was retired (a newer head set replaced it)`,
        ));
      }
      return new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { label, resolve, reject });
        const copy = input.slice();
        port.postMessage(request(id, copy), [copy.buffer]);
      });
    };

  const stages: WakeWordStages = {
    mel: call('mel', (id, input) => ({ type: 'run', id, stage: 'mel', input })),
    embed: call('embed', (id, input) => ({ type: 'run', id, stage: 'embed', input })),
    heads: Object.fromEntries(headIds.map((head): [string, WakeHeadStage] =>
      [head, call(`wake head "${head}"`, (id, input) => ({ type: 'run', id, stage: 'wake', head, input }))])),
  };
  return { stages, retire };
}

function createWakeWorker(): WakeWorkerPort {
  return new Worker(new URL('../workers/wakeword.worker.ts', import.meta.url), { type: 'module' });
}

/**
 * ONE wake worker per MODEL SET (mel, embedding, and the set of head id -> URL
 * pairs), shared by every detector built on it: the models do not depend on
 * the thresholds, and useVoiceSession REBUILDS the detector when a threshold
 * changes and never disposes the old one -- a worker per detector would leak
 * an onnxruntime instance per slider move. A different head set (a wake word
 * bound on or turned off) loads fresh sessions in a new worker, and ONCE IT HAS
 * LOADED every other loaded set is RETIRED and forgotten: terminated as soon as
 * it has no call in flight (so a detector mid-feed finishes its frame instead
 * of hanging), every later call rejected naming the retirement. Retiring only
 * after the new set loads keeps the old detector working through a failed
 * load. The one caller (useVoiceSession#ensureWakeDetector) serialises its
 * loads, so "the set loaded last" is "the set in use". A failed load or a
 * crashed worker is evicted, so the next load starts a fresh one.
 */
const workerStages = new Map<string, Promise<WakeWordStages>>();
/** The LOADED sets' retire handles, by the same key: only a loaded set can be retired. */
const workerRetirers = new Map<string, () => void>();

/** Order-independent: the same heads listed in another order share a worker. */
function modelSetKey(urls: WakeWordModelUrls): string {
  const heads = Object.entries(urls.heads).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify([urls.mel, urls.embedding, heads]);
}

function loadWorkerStages(urls: WakeWordModelUrls, createWorker: () => WakeWorkerPort): Promise<WakeWordStages> {
  const key = modelSetKey(urls);
  const cached = workerStages.get(key);
  if (cached) return cached;

  const loading: Promise<WakeWordStages> = new Promise((resolve, reject) => {
    const port = createWorker();
    const failLoad = (message: string) => {
      port.terminate();
      evict();
      reject(new Error(message));
    };
    port.onerror = (e: ErrorEvent) =>
      failLoad(`wake word: worker failed to start: ${e.message || 'unknown worker error'}`);
    port.onmessage = (e: MessageEvent) => {
      const msg = e.data as WakeWorkerResponse;
      if (msg.type === 'loaded') {
        const handle = workerStagesHandle(port, Object.keys(urls.heads), evict);
        // This set is now the one in use: retire every other LOADED set.
        for (const [otherKey, retire] of workerRetirers) {
          workerRetirers.delete(otherKey);
          workerStages.delete(otherKey);
          retire();
        }
        workerRetirers.set(key, handle.retire);
        resolve(handle.stages);
      } else if (msg.type === 'load-error') failLoad(msg.message);
    };
    const req: WakeWorkerRequest = { type: 'load', urls };
    port.postMessage(req, []);
  });
  function evict(): void {
    if (workerStages.get(key) !== loading) return;
    workerStages.delete(key);
    workerRetirers.delete(key);
  }
  workerStages.set(key, loading);
  return loading;
}

/**
 * Load the openWakeWord ONNX models (mel, embedding, every head in
 * `urls.heads`) in the wake worker and return a detector whose stages run
 * there, scoring the heads named in `config.heads`. Rejects -- naming the
 * worker, the model, or the head id -- if the worker fails to start or a model
 * fails to load; there is no main-thread fallback.
 * @param createWorker injectable for tests; defaults to the real module worker.
 */
export async function loadWakeWordDetector(
  urls: WakeWordModelUrls,
  config: WakeWordConfig,
  createWorker: () => WakeWorkerPort = createWakeWorker,
): Promise<WakeWordDetector> {
  const stages = await loadWorkerStages(urls, createWorker);
  return createWakeWordDetector(stages, config);
}

/** Test-only: forget the shared wake worker. */
export function __resetWakeWordWorkerForTests(): void {
  workerStages.clear();
  workerRetirers.clear();
}

/**
 * The self-hosted model FILES committed under client/public/models/: the two
 * shared stages and the built-in hey_jarvis head (`wake`). Kept flat because
 * VoiceDiagnosticsPage probes each file by name; a loader call builds its
 * WakeWordModelUrls from these.
 */
export const WAKE_WORD_MODEL_URLS: { mel: string; embedding: string; wake: string } = {
  mel: '/models/melspectrogram.onnx',
  embedding: '/models/embedding_model.onnx',
  wake: '/models/hey_jarvis_v0.1.onnx',
};
