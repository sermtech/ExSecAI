/**
 * Kokoro model loader with explicit dtype and ONNX thread control.
 *
 * kokoro-js's own KokoroTTS.from_pretrained() forwards only { dtype, device,
 * progress_callback } to the underlying transformers.js model -- it does NOT
 * accept session_options, so there is no way through its public wrapper to cap
 * onnxruntime's thread count. But its KokoroTTS class constructor is public
 * (model, tokenizer), and @huggingface/transformers exports the model +
 * tokenizer classes whose from_pretrained() DOES plumb session_options into
 * InferenceSession.create (models.js). So we build the model ourselves with the
 * thread caps we want, then hand it to the stock KokoroTTS class.
 *
 * Why this matters (measured 2026-07-23): the previous default dtype 'q8' is
 * ~6x SLOWER and ~140x more jittery than 'fp32' on this x86 CPU (int8 kernels
 * are poorly optimized), and onnxruntime defaults intra-op threads to ALL
 * physical cores per session -- on a many-core box shared with the LLM/STT/
 * embedding workers that oversubscription is the residual source of run-to-run
 * variance. Both are fixed here: fp32 by default, threads capped via real
 * SessionOptions (OMP_NUM_THREADS alone is ignored by this ORT build).
 *
 * This module is pure (no top-level side effects, no IPC guard) so it can be
 * unit-tested by injecting fake transformers/kokoro modules.
 *
 * @param {Object} args
 * @param {string} args.dtype - required, e.g. 'fp32' | 'fp16' | 'q8'. No default: the caller resolves it.
 * @param {number} args.intraOpNumThreads - required, positive integer.
 * @param {number} [args.interOpNumThreads=1]
 * @param {'sequential'|'parallel'} [args.executionMode='sequential']
 * @param {string} [args.modelId]
 * @param {any} [args.transformersModule] - test seam: { StyleTextToSpeech2Model, AutoTokenizer }
 * @param {any} [args.kokoroModule] - test seam: { KokoroTTS }
 * @returns {Promise<{ tts: any, voiceList: string[] }>}
 */
export async function loadKokoroModel({
  dtype,
  intraOpNumThreads,
  interOpNumThreads = 1,
  executionMode = 'sequential',
  modelId = 'onnx-community/Kokoro-82M-v1.0-ONNX',
  transformersModule,
  kokoroModule,
} = {}) {
  if (typeof dtype !== 'string' || dtype.length === 0) {
    throw new Error('loadKokoroModel: dtype is required (e.g. "fp32")');
  }
  if (!Number.isInteger(intraOpNumThreads) || intraOpNumThreads < 1) {
    throw new Error(`loadKokoroModel: intraOpNumThreads must be a positive integer, got ${intraOpNumThreads}`);
  }

  // @ts-ignore - both are optional dependencies, imported lazily unless injected.
  const transformers = transformersModule || await import('@huggingface/transformers');
  // @ts-ignore
  const kokoro = kokoroModule || await import('kokoro-js');

  const { StyleTextToSpeech2Model, AutoTokenizer } = transformers;
  const { KokoroTTS } = kokoro;

  const model = await StyleTextToSpeech2Model.from_pretrained(modelId, {
    dtype,
    device: 'cpu',
    session_options: { intraOpNumThreads, interOpNumThreads, executionMode },
  });
  const tokenizer = await AutoTokenizer.from_pretrained(modelId);

  const tts = new KokoroTTS(model, tokenizer);
  const voiceList = Object.keys(tts.voices || {});
  return { tts, voiceList };
}
