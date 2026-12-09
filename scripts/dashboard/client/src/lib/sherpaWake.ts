/**
 * Sherpa-onnx wake detector: open-vocabulary keyword spotting on the
 * @sherpaw/kws 0.3.0 WASM, in its own Web Worker. The spec, and the evidence for
 * every number here, is docs/plans/2026-10-22-sherpa-wake-engine.md (spike:
 * TMP/wake-sherpa/FINDINGS.md). Like the openWakeWord detector in wakeWord.ts it
 * runs entirely on the device: no audio leaves before the wake word fires.
 *
 * - Model: sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20, chunk-16, int8 encoder
 *   and joiner, fp32 decoder, packed by scripts/pack-kws-model.py into
 *   public/models/kws-zh-en/ with the model's own en.phone lexicon beside it.
 * - A typed phrase becomes phone tokens by uppercasing each word and looking it
 *   up in en.phone, so a word is matched by how it SOUNDS. A word that is not
 *   there REJECTS the load; nothing guesses a pronunciation.
 * - Upstream bug sherpa-onnx #3990: after ~1.5 s of trailing blanks the spotter
 *   resets its encoder state, so a keyword starting just before that is lost
 *   (dead windows every ~1.6 s). Workaround measured in the spike (79% -> 92%
 *   recall): TWO native spotters on one module, the second fed from 0.8 s
 *   later, a hit on either counting once per label within 1.2 s.
 *
 * Only `import type` from the sherpaw packages here: this module is imported on
 * the main thread, and the WASM glue must stay in the worker's bundle
 * (workers/sherpawake.worker.ts passes the real runtime in).
 */
import type { KWSModule, KWSModel, KeywordEntry } from '@sherpaw/kws/core';
import type { WakeResult, WakeWordDetector } from './wakeWord';

/** Keyword boost (sherpa "score"). The spike's best; fixed in code, not a setting. */
export const SHERPA_WAKE_BOOST = 2.0;
/** Keyword trigger threshold. The spike's best; fixed in code, not a setting. */
export const SHERPA_WAKE_THRESHOLD = 0.15;
/** The second stream starts this much later: half the ~1.6 s reset period (#3990). */
export const SHERPA_STREAM_OFFSET_S = 0.8;
/** Two streams hearing one utterance count once within this window, per label. */
export const SHERPA_DEDUPE_S = 1.2;

const SAMPLE_RATE = 16000;
const OFFSET_SAMPLES = Math.round(SHERPA_STREAM_OFFSET_S * SAMPLE_RATE);
const DEDUPE_SAMPLES = Math.round(SHERPA_DEDUPE_S * SAMPLE_RATE);

/** Same-origin URLs only: the app is served with COEP require-corp. Precached by public/sw.js. */
export const SHERPA_WAKE_ASSETS = {
  data: '/models/kws-zh-en/preload.data',
  metadata: '/models/kws-zh-en/preload.js.metadata',
  lexicon: '/models/kws-zh-en/en.phone',
  /** OUR pronunciations, ADDED to the model's (never replacing them); hand-curated. */
  extraLexicon: '/models/kws-zh-en/en.extra.phone',
} as const;

/** Where scripts/pack-kws-model.py puts each file in the module's virtual filesystem. */
export const SHERPA_MODEL_PATHS: KWSModel = {
  encoder: '/encoder.onnx',
  decoder: '/decoder.onnx',
  joiner: '/joiner.onnx',
  tokens: '/tokens.txt',
};

// ---------------------------------------------------------------------------
// Phrases -> keyword entries
// ---------------------------------------------------------------------------

/**
 * Most pronunciations one phrase may expand to (the product over its words). A
 * bound, because every match is another path the decoder keeps alive.
 */
export const SHERPA_MAX_MATCHES = 32;

/**
 * Parse a lexicon: one `WORD PH1 PH2 ...` per line, `#` lines are comments. A
 * word may appear on SEVERAL lines and every pronunciation is kept, in file
 * order (exact duplicates dropped). It used to be a word -> one-list Map, so a
 * second line silently overwrote the first and a word could be heard only one
 * way: en.phone's OWNER ("OH-nyo") caught 0/30 clips that "OH-nur-oh" caught
 * 24/30 (2026-10-22, docs/plans/2026-10-22-sherpa-wake-engine.md).
 */
export function parseLexicon(text: string): Map<string, string[][]> {
  const lexicon = new Map<string, string[][]>();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [word, ...phones] = trimmed.split(/\s+/);
    if (!phones.length) continue;
    const known = lexicon.get(word) ?? [];
    if (!known.some((p) => p.join(' ') === phones.join(' '))) known.push(phones);
    lexicon.set(word, known);
  }
  return lexicon;
}

/**
 * One keyword per phrase, labelled with the phrase as typed (trimmed), with one
 * match per COMBINATION of its words' pronunciations -- sherpa reports the label
 * whichever match fired. Throws `not in the wake-word dictionary: A, B` naming
 * every unknown word (sherpa's own tokenizer silently SKIPS such a phrase), and
 * `too many pronunciations for "<phrase>": N (max 32)` past the cap.
 */
export function phrasesToKeywords(phrases: readonly string[], lexicon: ReadonlyMap<string, readonly (readonly string[])[]>): KeywordEntry[] {
  const missing: string[] = [];
  const entries = phrases.map((phrase) => {
    let combos: string[][] = [[]];
    for (const word of phrase.trim().toUpperCase().split(/\s+/)) {
      const ways = lexicon.get(word);
      if (!ways) {
        if (!missing.includes(word)) missing.push(word);
        continue;
      }
      combos = combos.flatMap((head) => ways.map((phones) => [...head, ...phones]));
    }
    if (combos.length > SHERPA_MAX_MATCHES) {
      throw new Error(`too many pronunciations for "${phrase.trim()}": ${combos.length} (max ${SHERPA_MAX_MATCHES})`);
    }
    return {
      label: phrase.trim(),
      score: SHERPA_WAKE_BOOST,
      threshold: SHERPA_WAKE_THRESHOLD,
      matches: combos.map((tokens) => ({ tokens })),
    };
  });
  if (missing.length) throw new Error(`not in the wake-word dictionary: ${missing.join(', ')}`);
  return entries;
}

// ---------------------------------------------------------------------------
// The two-stream engine (runs in the worker)
// ---------------------------------------------------------------------------

/** The slice of a @sherpaw/kws/core native spotter the engine uses. */
export interface NativeSpotterLike {
  processAudio(samples: Float32Array, sampleRate: number): readonly { label: string }[];
  reset(): void;
}

/** Synchronous engine inside the worker: feed 16 kHz PCM, get the phrase that fired or null. */
export interface SherpaEngine {
  feed(pcm: Float32Array): string | null;
  reset(): void;
}

/** The native spotter throws on any sample outside [-1, 1]; one loud mic sample must not kill wake. */
function clampPcm(pcm: Float32Array): Float32Array {
  for (const s of pcm) {
    if (s > 1 || s < -1) return pcm.map((v) => Math.max(-1, Math.min(1, v)));
  }
  return pcm;
}

/** Two native streams, the second offset by 0.8 s, hits de-duplicated per label within 1.2 s. */
export function createTwoStreamSpotter(streams: readonly [NativeSpotterLike, NativeSpotterLike]): SherpaEngine {
  let fed = 0; // samples received since the last reset
  let lastFire = new Map<string, number>();

  return {
    feed(input) {
      const pcm = clampPcm(input);
      const start = fed;
      fed += pcm.length;
      let fired: string | null = null;
      streams.forEach((stream, i) => {
        const offset = i * OFFSET_SAMPLES;
        if (fed <= offset) return;
        const hits = stream.processAudio(pcm.subarray(Math.max(0, offset - start)), SAMPLE_RATE);
        for (const { label } of hits) {
          const prev = lastFire.get(label);
          if (prev !== undefined && fed - prev < DEDUPE_SAMPLES) continue;
          lastFire.set(label, fed);
          fired ??= label;
        }
      });
      return fired;
    },
    reset() {
      for (const s of streams) s.reset();
      fed = 0;
      lastFire = new Map();
    },
  };
}

/** The downloaded pack, as scripts/pack-kws-model.py wrote it. */
export interface SherpaPack {
  data: Uint8Array;
  metadata: { files: { filename: string; start: number; end: number }[]; remote_package_size: number };
  lexicon: string;
}

/** The real @sherpaw/kws/core + @sherpaw/preloader functions, injected by the worker (or a test). */
export interface SherpaRuntime {
  initKWSModule(): Promise<KWSModule>;
  createKeywordSpotter(module: KWSModule, config: { model: KWSModel; keywords: readonly KeywordEntry[] }): NativeSpotterLike;
  loadData(options: { module: KWSModule; data: Uint8Array; metadata: SherpaPack['metadata'] }): void;
}

/**
 * Engine factory: the KWS module is initialised ONCE and the pack mounted into
 * its filesystem ONCE per worker; each engine then creates two native spotters
 * over those files. A failed step is not cached, so the next load retries it.
 */
export function createSherpaEngineFactory(
  runtime: SherpaRuntime,
  loadPack: () => Promise<SherpaPack>,
): (phrases: readonly string[]) => Promise<SherpaEngine> {
  let module: Promise<KWSModule> | null = null;
  let mounted: Promise<{ module: KWSModule; lexicon: Map<string, string[][]> }> | null = null;

  function mount() {
    if (!mounted) {
      if (!module) {
        module = runtime.initKWSModule();
        module.catch(() => { module = null; });
      }
      const modulePromise = module;
      mounted = Promise.all([modulePromise, loadPack()]).then(([m, pack]) => {
        runtime.loadData({ module: m, data: pack.data, metadata: pack.metadata });
        return { module: m, lexicon: parseLexicon(pack.lexicon) };
      });
      mounted.catch(() => { mounted = null; });
    }
    return mounted;
  }

  return async (phrases) => {
    const { module: m, lexicon } = await mount();
    const config = { model: SHERPA_MODEL_PATHS, keywords: phrasesToKeywords(phrases, lexicon) };
    return createTwoStreamSpotter([runtime.createKeywordSpotter(m, config), runtime.createKeywordSpotter(m, config)]);
  };
}

/**
 * Fetch the four committed assets. A non-2xx rejects naming the URL. The two
 * lexicons are joined into one text (the model's first, ours appended) so a word
 * in both keeps every pronunciation.
 */
export async function fetchSherpaPack(fetchFn: typeof fetch = fetch): Promise<SherpaPack> {
  const get = async (url: string) => {
    const res = await fetchFn(url);
    if (!res.ok) throw new Error(`sherpa wake: model fetch failed (${url}): HTTP ${res.status}`);
    return res;
  };
  const [data, metadata, lexicon, extraLexicon] = await Promise.all([
    get(SHERPA_WAKE_ASSETS.data).then((r) => r.arrayBuffer()),
    get(SHERPA_WAKE_ASSETS.metadata).then((r) => r.json() as Promise<SherpaPack['metadata']>),
    get(SHERPA_WAKE_ASSETS.lexicon).then((r) => r.text()),
    get(SHERPA_WAKE_ASSETS.extraLexicon).then((r) => r.text()),
  ]);
  return { data: new Uint8Array(data), metadata, lexicon: `${lexicon}\n${extraLexicon}` };
}

// ---------------------------------------------------------------------------
// Worker protocol
// ---------------------------------------------------------------------------

export type SherpaWorkerRequest =
  | { type: 'load'; key: string; phrases: string[] }
  | { type: 'feed'; id: number; key: string; pcm: Float32Array }
  | { type: 'reset'; key: string };

export type SherpaWorkerResponse =
  | { type: 'loaded'; key: string }
  | { type: 'load-error'; key: string; message: string }
  | { type: 'result'; id: number; phrase: string | null }
  | { type: 'error'; id: number; message: string };

/** The slice of the Worker API the proxy uses (a real Worker satisfies it). */
export interface SherpaWorkerPort {
  postMessage(message: unknown, transfer: Transferable[]): void;
  onmessage: ((e: MessageEvent) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  terminate(): void;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Worker side: one engine per phrase set (key). Messages are handled in arrival
 * order and feed/reset are synchronous, so the proxy needs no chaining of its own.
 */
export function serveSherpaWake(
  scope: { postMessage(message: unknown, transfer: Transferable[]): void },
  loadEngine: (phrases: readonly string[]) => Promise<SherpaEngine>,
): (e: MessageEvent<SherpaWorkerRequest>) => void {
  const engines = new Map<string, SherpaEngine>();
  const reply = (msg: SherpaWorkerResponse) => scope.postMessage(msg, []);

  return (e) => {
    const req = e.data;
    if (req.type === 'load') {
      loadEngine(req.phrases).then(
        (engine) => { engines.set(req.key, engine); reply({ type: 'loaded', key: req.key }); },
        (err: unknown) => reply({ type: 'load-error', key: req.key, message: errorMessage(err) }),
      );
      return;
    }
    const engine = engines.get(req.key);
    if (req.type === 'reset') {
      // Unreachable through the proxy (a detector exists only after 'loaded');
      // throwing surfaces it as a worker error rather than a silent no-op.
      if (!engine) throw new Error(`sherpa wake: reset for an engine that is not loaded: ${req.key}`);
      engine.reset();
      return;
    }
    if (!engine) {
      reply({ type: 'error', id: req.id, message: `sherpa wake: no engine loaded for ${req.key}` });
      return;
    }
    try {
      reply({ type: 'result', id: req.id, phrase: engine.feed(req.pcm) });
    } catch (err) {
      reply({ type: 'error', id: req.id, message: errorMessage(err) });
    }
  };
}

interface SharedWorker {
  port: SherpaWorkerPort;
  dead: string | null;
  nextId: number;
  feeds: Map<number, { resolve: (r: WakeResult) => void; reject: (e: Error) => void }>;
  loads: Map<string, { resolve: () => void; reject: (e: Error) => void }>;
}

/**
 * ONE sherpa worker per page (the KWS module is initialised once in it), and one
 * detector per phrase set: useVoiceSession rebuilds the detector at each arm and
 * never disposes the old one, so the same phrases must not cost another pair of
 * native spotters. A crashed worker is forgotten with every detector it held.
 */
let shared: SharedWorker | null = null;
const detectors = new Map<string, Promise<WakeWordDetector>>();

function startWorker(createWorker: () => SherpaWorkerPort): SharedWorker {
  const w: SharedWorker = { port: createWorker(), dead: null, nextId: 1, feeds: new Map(), loads: new Map() };
  w.port.onmessage = (e: MessageEvent) => {
    const msg = e.data as SherpaWorkerResponse;
    if (msg.type === 'loaded' || msg.type === 'load-error') {
      const load = w.loads.get(msg.key);
      if (!load) return;
      w.loads.delete(msg.key);
      if (msg.type === 'loaded') load.resolve();
      else load.reject(new Error(msg.message));
      return;
    }
    const feed = w.feeds.get(msg.id);
    if (!feed) return;
    w.feeds.delete(msg.id);
    if (msg.type === 'error') feed.reject(new Error(msg.message));
    else if (msg.phrase === null) feed.resolve({ score: 0, fired: false });
    else feed.resolve({ score: 1, fired: true, phrase: msg.phrase });
  };
  w.port.onerror = (e: ErrorEvent) => {
    const reason = `sherpa wake: worker failed: ${e.message || 'unknown worker error'}`;
    w.dead = reason;
    w.port.terminate();
    if (shared === w) {
      shared = null;
      detectors.clear();
    }
    for (const p of [...w.feeds.values(), ...w.loads.values()]) p.reject(new Error(reason));
    w.feeds.clear();
    w.loads.clear();
  };
  return w;
}

function makeDetector(w: SharedWorker, key: string): WakeWordDetector {
  return {
    kind: 'hit',
    feed(audio) {
      if (w.dead !== null) return Promise.reject(new Error(w.dead));
      return new Promise((resolve, reject) => {
        const id = w.nextId++;
        w.feeds.set(id, { resolve, reject });
        const pcm = audio.slice(); // transferred: the caller keeps its own buffer
        const req: SherpaWorkerRequest = { type: 'feed', id, key, pcm };
        w.port.postMessage(req, [pcm.buffer]);
      });
    },
    reset() {
      if (w.dead !== null) return; // every later feed rejects with the cause
      const req: SherpaWorkerRequest = { type: 'reset', key };
      w.port.postMessage(req, []);
    },
  };
}

function createSherpaWorker(): SherpaWorkerPort {
  return new Worker(new URL('../workers/sherpawake.worker.ts', import.meta.url), { type: 'module' });
}

/**
 * Load the sherpa detector for `phrases` in the shared sherpa worker. Rejects
 * naming the cause -- the worker, a model fetch, or a word missing from the
 * lexicon (`not in the wake-word dictionary: XYZ`). No main-thread fallback and
 * no fallback to the other engine.
 * @param createWorker injectable for tests; defaults to the real module worker.
 */
export function loadSherpaWakeDetector(
  { phrases }: { phrases: readonly string[] },
  createWorker: () => SherpaWorkerPort = createSherpaWorker,
): Promise<WakeWordDetector> {
  const key = JSON.stringify(phrases);
  const cached = detectors.get(key);
  if (cached) return cached;

  if (!shared) shared = startWorker(createWorker);
  const w = shared;
  const loading = new Promise<WakeWordDetector>((resolve, reject) => {
    w.loads.set(key, { resolve: () => resolve(makeDetector(w, key)), reject });
    const req: SherpaWorkerRequest = { type: 'load', key, phrases: [...phrases] };
    w.port.postMessage(req, []);
  });
  detectors.set(key, loading);
  loading.catch(() => { if (detectors.get(key) === loading) detectors.delete(key); });
  return loading;
}

/** Test-only: forget the shared sherpa worker and its detectors. */
export function __resetSherpaWakeWorkerForTests(): void {
  shared = null;
  detectors.clear();
}
