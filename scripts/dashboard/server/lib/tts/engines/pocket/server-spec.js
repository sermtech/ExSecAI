/**
 * How one pocket server is started: `serve` on IPv4 loopback for one language
 * model, int8-quantized (the measured winner: 5.7x realtime, 584 MB), with the
 * same thread budget kokoro gets (RAYON_NUM_THREADS is honoured, phase 0 F3),
 * reading weights from `hubCache` (HF_HUB_CACHE; see hf-cache.js for why it is
 * passed explicitly).
 */
import path from 'node:path';

/**
 * @param {{ exePath: string, model: string, configDir: string, threads: number, hubCache: string }} args
 * @returns {import('../../local-server-process.js').ServerSpec}
 */
export function pocketServerSpec({ exePath, model, configDir, threads, hubCache }) {
  return {
    name: `pocket-${model}`,
    command: exePath,
    args: (port) => ['serve', '--host', '127.0.0.1', '--port', String(port), '--language', model, '--quantize'],
    env: { RAYON_NUM_THREADS: String(threads), HF_HUB_CACHE: hubCache },
    healthPath: '/',
    pidFile: path.join(configDir, `.pocket-tts-${model}.pid`),
    logFile: path.join(configDir, `pocket-tts-${model}.log`),
  };
}
