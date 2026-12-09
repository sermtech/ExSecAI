/**
 * REST API routes for Text-to-Speech.
 * Provides status, voice listing, and synthesis endpoints.
 */
import { Router } from 'express';
import { isTTSAvailable } from '../../lib/tts-service.js';
import { getSharedTTSCache } from '../../lib/tts-cache.js';

/**
 * Create TTS router.
 * @param {any} ttsService - the speech facade (lib/tts/speech-service.js)
 * @param {{ shouldWarm?: () => boolean }} [opts] - `shouldWarm` answers "would a
 *   browser actually speak through kokoro right now"; see GET /voices below.
 *   Absent means yes, which is what every existing caller and test expects.
 * @returns {Router}
 */
export default function ttsRouter(ttsService, { shouldWarm = () => true } = {}) {
  const router = Router();

  /**
   * GET /api/tts/status
   * Returns TTS service availability and readiness.
   */
  router.get('/status', async (req, res) => {
    const available = await isTTSAvailable();
    res.json({
      available,
      ready: ttsService.isReady,
      currentVoice: ttsService.currentVoice,
    });
  });

  /**
   * GET /api/tts/stats
   * Returns LRU audio cache statistics for manual inspection.
   */
  router.get('/stats', (req, res) => {
    res.json({
      cache: getSharedTTSCache().stats(),
      poolReady: ttsService.isReady,
      currentVoice: ttsService.currentVoice,
    });
  });

  /**
   * GET /api/tts/engines
   * Every server speech engine: id, label, capabilities, voices, and which one
   * voice.json selects. The settings panel draws itself from this, so it never
   * needs its own copy of an engine's facts. Loads no model.
   */
  router.get('/engines', (req, res) => {
    res.json(ttsService.engines());
  });

  /**
   * GET /api/tts/voices
   * Returns list of available voices.
   *
   * LISTING VOICES IS NOT A REASON TO LOAD KOKORO. Both chat sockets prefetch
   * this on mount with no dependency on the voice settings
   * (`useChatSocket`/`useWorkspaceAgentSocket`), so an unconditional warm forked
   * a ~723MB pool on every page load -- including on the DEFAULT `browser`
   * backend, where the device speaks and kokoro is never used at all. It became
   * more expensive once a quiet pool is released, since the next tab open pays
   * the cold ONNX load again. When the pool is not wanted we answer with the
   * catalogue we already hold: it survives `release()` (only `shutdown()` clears
   * it), and before any session it is empty, which is exactly the "not loaded"
   * state the Voice panel already renders and explains.
   */
  router.get('/voices', async (req, res) => {
    try {
      if (!ttsService.isReady && shouldWarm()) {
        await ttsService.start();
      }
      const voices = ttsService.listVoices();
      // Group voices by language prefix
      const grouped = voices.map((id) => ({ id, name: id, language: ttsService.voiceGroup(id) }));
      res.json(grouped);
    } catch (err) {
      res.status(500).json({ error: 'Failed to list voices: ' + err.message });
    }
  });

  /**
   * POST /api/tts/synthesize
   * Body: { text: string, voice?: string, speed?: number }
   * Returns: audio/wav binary
   */
  router.post('/synthesize', async (req, res) => {
    const { text, voice, speed } = req.body || {};

    if (!text || typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({ error: 'Missing or empty text field' });
    }

    try {
      if (!ttsService.isReady) {
        await ttsService.start();
      }

      const result = await ttsService.synthesize(text, { voice, speed });
      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Content-Length', result.audio.length);
      res.setHeader('X-TTS-Duration-Ms', String(result.duration_ms));
      res.setHeader('X-TTS-Sample-Rate', String(result.sampleRate));
      res.send(result.audio);
    } catch (err) {
      console.error('[TTS Route] Synthesis error:', err.message);
      res.status(500).json({ error: 'Synthesis failed: ' + err.message });
    }
  });

  return router;
}
