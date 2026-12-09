// Kokoro compute-device probe -- the empirical gate for the TTS device setting.
// Usage: node test/manual/tts-device-probe.mjs [device] [dtype]
// Mirrors scripts/dashboard/server/lib/tts-model-loader.js but with a device arg.
// Run before ever exposing a non-CPU device option: a control whose capability
// is false is not rendered (VoiceRosterEditor rule).
const device = process.argv[2] || 'dml';
const dtype = process.argv[3] || 'fp32';
const t0 = Date.now();
const { StyleTextToSpeech2Model, AutoTokenizer } = await import('@huggingface/transformers');
const { KokoroTTS } = await import('kokoro-js');
const modelId = 'onnx-community/Kokoro-82M-v1.0-ONNX';
console.log(`[probe] loading kokoro dtype=${dtype} device=${device} ...`);
const model = await StyleTextToSpeech2Model.from_pretrained(modelId, {
  dtype,
  device,
  ...(device === 'cpu' ? { session_options: { intraOpNumThreads: 4, interOpNumThreads: 1, executionMode: 'sequential' } } : {}),
});
const tokenizer = await AutoTokenizer.from_pretrained(modelId);
const tts = new KokoroTTS(model, tokenizer);
const tLoad = Date.now();
console.log(`[probe] loaded in ${tLoad - t0}ms; voices=${Object.keys(tts.voices || {}).length}`);
const text = 'The compute device setting works. This sentence proves synthesis on this device.';
try {
  const a0 = Date.now();
  const audio = await tts.generate(text, { voice: 'af_heart' });
  const a1 = Date.now();
  const samples = audio?.audio?.length ?? 0;
  console.log(`[probe] synth1 ${a1 - a0}ms samples=${samples} sr=${audio?.sampling_rate}`);
  const b0 = Date.now();
  const audio2 = await tts.generate(text, { voice: 'af_heart' });
  const b1 = Date.now();
  console.log(`[probe] synth2 ${b1 - b0}ms samples=${audio2?.audio?.length ?? 0}`);
  let peak = 0;
  const arr = audio2?.audio || [];
  for (let i = 0; i < arr.length; i++) { const v = Math.abs(arr[i]); if (v > peak) peak = v; }
  console.log(`[probe] peak=${peak.toFixed(4)}`);
  console.log(`[probe] RESULT device=${device} dtype=${dtype} ok=${samples > 0 && peak > 0.01}`);
} catch (err) {
  console.log(`[probe] SYNTH FAILED device=${device} dtype=${dtype}: ${String(err && err.message).slice(0, 300)}`);
  console.log(`[probe] RESULT device=${device} dtype=${dtype} ok=false`);
  process.exit(1);
}
