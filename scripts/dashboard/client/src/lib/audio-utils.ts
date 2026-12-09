/**
 * Shared audio utility functions for STT pipelines.
 * Used by the capture hook (server-stt PCM16 resample/encode) and the VAD path.
 */

const SINC_KERNEL_A = 3;

/**
 * Windowed sinc (Lanczos) resampler for converting capture rate to target rate.
 * Uses sinc(x) * sinc(x/a) kernel where a = SINC_KERNEL_A.
 */
export function resampleSinc(audioData: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return audioData;

  const ratio = fromRate / toRate;
  const newLength = Math.round(audioData.length / ratio);
  const result = new Float32Array(newLength);
  const a = SINC_KERNEL_A;

  for (let i = 0; i < newLength; i++) {
    const srcPos = i * ratio;
    const srcCenter = Math.floor(srcPos);
    let sample = 0;
    let weightSum = 0;

    const jStart = Math.max(0, srcCenter - a + 1);
    const jEnd = Math.min(audioData.length - 1, srcCenter + a);

    for (let j = jStart; j <= jEnd; j++) {
      const x = srcPos - j;
      let weight: number;

      if (Math.abs(x) < 1e-6) {
        weight = 1.0;
      } else if (Math.abs(x) >= a) {
        weight = 0.0;
      } else {
        const piX = Math.PI * x;
        const piXOverA = piX / a;
        weight = (Math.sin(piX) / piX) * (Math.sin(piXOverA) / piXOverA);
      }

      sample += audioData[j] * weight;
      weightSum += weight;
    }

    result[i] = weightSum > 0 ? sample / weightSum : 0;
  }

  return result;
}

/** Convert Float32Array audio to PCM16 little-endian for binary WebSocket transfer. */
export function float32ToPcm16(float32: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(float32.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < float32.length; i++) {
    const clamped = Math.max(-1, Math.min(1, float32[i]));
    view.setInt16(i * 2, clamped * 0x7fff, true); // little-endian
  }
  return buffer;
}

export const TARGET_SAMPLE_RATE = 16000;

/**
 * Decode base64 PCM16 little-endian audio to Float32Array for Web Audio API playback.
 * Each sample is a signed 16-bit integer divided by 32768 to normalize to [-1, 1].
 */
export function pcm16Base64ToFloat32(base64: string): Float32Array {
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 32768;
  }
  return float32;
}
