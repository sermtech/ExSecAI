/**
 * One request to a pocket server's `POST /tts` (layer L3). Yields the response
 * body as it arrives. Ending the iteration early -- a break, a thrown error, or
 * the caller's AbortSignal -- aborts the request, which closes the connection;
 * the server then stops generating (measured, phase 0 F1), so a barge-in costs
 * nothing on the next request.
 */
import { TtsError } from '../../contract.js';

/**
 * @param {{ baseUrl: string, text: string, voice: string, signal?: AbortSignal, fetchImpl?: typeof fetch }} args
 * @returns {AsyncGenerator<Uint8Array>}
 */
export async function* streamTts({ baseUrl, text, voice, signal, fetchImpl = fetch }) {
  const ac = new AbortController();
  const onAbort = () => ac.abort(signal.reason);
  if (signal?.aborted) onAbort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const form = new FormData();
    form.append('text', text);
    form.append('voice_url', voice);
    const res = await fetchImpl(`${baseUrl}/tts`, { method: 'POST', body: form, signal: ac.signal });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 200);
      throw new TtsError(res.status === 400 ? 'VOICE_UNKNOWN' : 'ENGINE_CRASHED',
        `pocket /tts answered ${res.status} for voice "${voice}": ${body}`);
    }
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    ac.abort(); // no-op after a complete read; closes the connection otherwise
  }
}
