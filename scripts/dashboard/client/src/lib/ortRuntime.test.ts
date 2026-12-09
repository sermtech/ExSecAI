import { describe, it, expect, beforeEach } from 'vitest';
import { configureOrtEnv, loadOrt, ORT_WASM_PATH, __resetOrtRuntimeForTests } from './ortRuntime';

/** Minimal stand-in for the onnxruntime-web namespace's env surface. */
function fakeOrt() {
  return { env: { wasm: { numThreads: 8, simd: true, proxy: true, wasmPaths: undefined as unknown } } };
}

describe('ortRuntime', () => {
  beforeEach(() => __resetOrtRuntimeForTests());

  it('forces single-threaded wasm', () => {
    // LOAD-BEARING: onnxruntime >= 1.19 ships only pthreads wasm whose memory is
    // declared SHARED with a 2 GB maximum, which iOS refuses outright. We pin
    // 1.18 AND ask for 1 thread so the non-threaded ort-wasm-simd.wasm is used.
    const ort = fakeOrt();
    configureOrtEnv(ort as never);
    expect(ort.env.wasm.numThreads).toBe(1);
  });

  it('points wasmPaths at the self-hosted runtime', () => {
    const ort = fakeOrt();
    configureOrtEnv(ort as never);
    expect(ort.env.wasm.wasmPaths).toBe(ORT_WASM_PATH);
  });

  it('disables the proxy worker', () => {
    const ort = fakeOrt();
    configureOrtEnv(ort as never);
    expect(ort.env.wasm.proxy).toBe(false);
  });

  it('imports and configures the runtime once, no matter how many callers', async () => {
    let imports = 0;
    const ort = fakeOrt();
    const importer = async () => { imports += 1; return ort as never; };

    const [a, b] = await Promise.all([loadOrt(importer), loadOrt(importer)]);
    const c = await loadOrt(importer);

    expect(imports).toBe(1);
    expect(a).toBe(ort);
    expect(b).toBe(ort);
    expect(c).toBe(ort);
    expect(ort.env.wasm.numThreads).toBe(1);
  });

  it('does not cache a failed import, so a later call can retry', async () => {
    let calls = 0;
    const importer = async () => {
      calls += 1;
      if (calls === 1) throw new Error('network');
      return fakeOrt() as never;
    };
    await expect(loadOrt(importer)).rejects.toThrow('network');
    await expect(loadOrt(importer)).resolves.toBeDefined();
    expect(calls).toBe(2);
  });
});
