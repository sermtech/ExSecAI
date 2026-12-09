/**
 * CPU threads one speech engine process may use (layer L2), shared so pocket gets
 * exactly kokoro's budget (kokoro: OMP_NUM_THREADS; pocket: RAYON_NUM_THREADS,
 * which the binary honours -- measured, phase 0 F3). Moved from TTSService.
 *
 * Because TTS runs in its own process, this is independent of the embedding
 * worker's OMP_NUM_THREADS=1 throttle. A couple of threads keeps a synthesis from
 * starving to the 30s watchdog under load without inviting a CPU storm. Override
 * with env `TTS_ONNX_THREADS` (1..8).
 */
import os from 'node:os';

/** @returns {number} */
export function ttsThreadBudget() {
  const raw = process.env.TTS_ONNX_THREADS;
  if (raw) {
    const n = parseInt(raw, 10);
    if (Number.isFinite(n) && n >= 1) return Math.min(8, n);
  }
  const cpuCount = os.cpus().length || 2;
  return Math.max(2, Math.min(4, Math.floor(cpuCount / 2)));
}
