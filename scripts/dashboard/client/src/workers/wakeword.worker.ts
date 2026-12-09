/**
 * Wake-word inference worker: hosts the openWakeWord ONNX sessions (mel,
 * embedding, one per wake head) on their own onnxruntime-web instance, off the main
 * thread where the Silero VAD runs. The protocol, the reason, and the
 * main-thread proxy live in lib/wakeWord.ts; this file only wires the host to
 * the worker scope. Models and the wasm runtime are fetched same-origin
 * (/models/, /ort/), which COEP require-corp requires.
 */
import { createOrtStages, serveWakeWordStages } from '../lib/wakeWord';

// The client tsconfig types `self` as Window (DOM lib), so transfers go through
// the options form, which DedicatedWorkerGlobalScope.postMessage also accepts.
self.onmessage = serveWakeWordStages(
  { postMessage: (message, transfer) => self.postMessage(message, { transfer }) },
  createOrtStages,
);
