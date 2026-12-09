/**
 * Sherpa wake worker: initialises the @sherpaw/kws WASM module once, mounts the
 * committed model pack (/models/kws-zh-en/) into its filesystem, and runs the
 * two-stream keyword spotter for each phrase set the page loads. The protocol,
 * the #3990 workaround and the main-thread proxy live in lib/sherpaWake.ts; this
 * file only wires the real runtime to the worker scope. Every fetch is
 * same-origin, which COEP require-corp requires.
 */
import { initKWSModule, createKeywordSpotter } from '@sherpaw/kws/core';
import { loadData } from '@sherpaw/preloader';
import { createSherpaEngineFactory, fetchSherpaPack, serveSherpaWake } from '../lib/sherpaWake';

// The client tsconfig types `self` as Window (DOM lib), so transfers go through
// the options form, which DedicatedWorkerGlobalScope.postMessage also accepts.
self.onmessage = serveSherpaWake(
  { postMessage: (message, transfer) => self.postMessage(message, { transfer }) },
  createSherpaEngineFactory({ initKWSModule, createKeywordSpotter, loadData }, () => fetchSherpaPack(fetch)),
);
