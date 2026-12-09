import test from 'node:test';
import assert from 'node:assert/strict';
import { loadKokoroModel } from '../scripts/dashboard/server/lib/tts-model-loader.js';

// Injectable fakes so the loader is exercised without touching real ONNX/kokoro.
function fakeModules() {
  const calls = {};
  const fakeModel = { __isModel: true };
  const fakeTokenizer = { __isTokenizer: true };
  const transformersModule = {
    StyleTextToSpeech2Model: {
      from_pretrained: async (id, opts) => { calls.modelId = id; calls.modelOpts = opts; return fakeModel; },
    },
    AutoTokenizer: {
      from_pretrained: async (id, opts) => { calls.tokId = id; calls.tokOpts = opts; return fakeTokenizer; },
    },
  };
  let ctorArgs = null;
  class KokoroTTS {
    constructor(model, tokenizer) {
      ctorArgs = { model, tokenizer };
      this.voices = { af_heart: {}, am_adam: {} };
    }
  }
  const kokoroModule = { KokoroTTS };
  return {
    transformersModule,
    kokoroModule,
    calls,
    fakeModel,
    fakeTokenizer,
    getCtorArgs: () => ctorArgs,
  };
}

test('loadKokoroModel throws fail-fast when dtype is missing', async () => {
  const f = fakeModules();
  await assert.rejects(
    () => loadKokoroModel({ intraOpNumThreads: 4, transformersModule: f.transformersModule, kokoroModule: f.kokoroModule }),
    /dtype/,
  );
});

test('loadKokoroModel throws fail-fast when intraOpNumThreads is missing or not a positive integer', async () => {
  const f = fakeModules();
  await assert.rejects(
    () => loadKokoroModel({ dtype: 'fp32', transformersModule: f.transformersModule, kokoroModule: f.kokoroModule }),
    /intraOpNumThreads/i,
  );
  await assert.rejects(
    () => loadKokoroModel({ dtype: 'fp32', intraOpNumThreads: 0, transformersModule: f.transformersModule, kokoroModule: f.kokoroModule }),
    /intraOpNumThreads/i,
  );
});

test('loadKokoroModel passes dtype/device/session_options straight to StyleTextToSpeech2Model.from_pretrained', async () => {
  const f = fakeModules();
  await loadKokoroModel({ dtype: 'fp32', intraOpNumThreads: 3, transformersModule: f.transformersModule, kokoroModule: f.kokoroModule });
  assert.equal(f.calls.modelOpts.dtype, 'fp32');
  assert.equal(f.calls.modelOpts.device, 'cpu');
  assert.equal(f.calls.modelOpts.session_options.intraOpNumThreads, 3);
  assert.equal(f.calls.modelOpts.session_options.interOpNumThreads, 1);
  assert.equal(f.calls.modelOpts.session_options.executionMode, 'sequential');
});

test('loadKokoroModel constructs KokoroTTS via the public (model, tokenizer) constructor', async () => {
  const f = fakeModules();
  await loadKokoroModel({ dtype: 'fp32', intraOpNumThreads: 4, transformersModule: f.transformersModule, kokoroModule: f.kokoroModule });
  const args = f.getCtorArgs();
  assert.equal(args.model, f.fakeModel);
  assert.equal(args.tokenizer, f.fakeTokenizer);
});

test('loadKokoroModel derives voiceList from tts.voices keys', async () => {
  const f = fakeModules();
  const { voiceList } = await loadKokoroModel({ dtype: 'fp32', intraOpNumThreads: 4, transformersModule: f.transformersModule, kokoroModule: f.kokoroModule });
  assert.deepEqual([...voiceList].sort(), ['af_heart', 'am_adam']);
});
