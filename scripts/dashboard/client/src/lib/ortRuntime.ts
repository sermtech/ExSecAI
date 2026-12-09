/**
 * The ONE place onnxruntime-web is loaded and configured.
 *
 * Every in-browser ONNX consumer (wake word, Silero VAD) must go through
 * loadOrt() -- never `import('onnxruntime-web')` directly -- so the runtime is
 * imported once and configured identically everywhere.
 *
 * WHY THIS EXISTS (measured on an iPadOS 17 device, 2026-07-24):
 * in-browser inference failed with
 *     no available backend found. ERR: [wasm] RangeError: Out of memory
 * A raw WebAssembly.Memory probe on that device isolated the cause with no ONNX
 * involved at all:
 *     non-shared  16..4096 MB -> ok
 *     shared      1024 MB ok, 2048 MB -> RangeError: Out of memory
 * onnxruntime-web >= 1.19 ships ONLY pthreads ("-threaded") wasm binaries whose
 * memory is declared SHARED with a 2 GB maximum -- exactly the reservation iOS
 * refuses. Setting numThreads = 1 is NOT sufficient on those builds, because the
 * binary itself declares shared memory. 1.18.0 is the last release that ships a
 * genuinely non-threaded ort-wasm-simd.wasm, which allocates ordinary
 * (non-shared) memory. So the package is PINNED to 1.18.0 (see package.json) and
 * we additionally ask for a single thread here so that binary is the one chosen.
 *
 * Consequence: do not upgrade onnxruntime-web without re-testing wake word on a
 * real iPhone/iPad. The Voice Diagnostics page (/voice-diagnostics) reproduces
 * the memory probe on any device.
 */
import type * as OrtTypes from 'onnxruntime-web';

type OrtNamespace = typeof OrtTypes;

/** Self-hosted runtime directory (client/public/ort/), served same-origin. */
export const ORT_WASM_PATH = '/ort/';

/**
 * Apply the settings every consumer depends on. Exported separately from
 * loadOrt so it is directly testable without importing the real runtime.
 */
export function configureOrtEnv(ort: OrtNamespace): OrtNamespace {
  ort.env.wasm.numThreads = 1;      // -> non-threaded ort-wasm-simd.wasm (iOS-safe)
  ort.env.wasm.wasmPaths = ORT_WASM_PATH;
  ort.env.wasm.proxy = false;
  return ort;
}

let cached: Promise<OrtNamespace> | null = null;

/**
 * Load and configure onnxruntime-web exactly once per page.
 * @param importer injectable for tests; defaults to the real dynamic import.
 */
export function loadOrt(
  importer: () => Promise<OrtNamespace> = () => import('onnxruntime-web'),
): Promise<OrtNamespace> {
  if (!cached) {
    // A failed import must not be cached, or one transient network error would
    // permanently disable voice for the rest of the session.
    cached = importer().then(configureOrtEnv).catch((err) => {
      cached = null;
      throw err;
    });
  }
  return cached;
}

/** Test-only: drop the memoized runtime. */
export function __resetOrtRuntimeForTests(): void {
  cached = null;
}
