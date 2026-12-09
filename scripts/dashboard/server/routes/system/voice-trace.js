import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { traceClientLines, MAX_CLIENT_LINES } from '../../lib/voice-trace.js';

/**
 * Sink for the CLIENT half of the voice trace, and a reader for both halves.
 *
 * The failing device is an iPhone with no reachable JavaScript console, so the
 * 200-line ring in `lib/voiceLog.ts` -- which records every stage of a mic press,
 * every state transition and every dropped turn -- was unreadable exactly when it
 * mattered. The browser ships it here on the diagnostic beacon's cadence and it
 * interleaves, in arrival order, with the server stages written by
 * `lib/voice-trace.js`. Reading one turn top to bottom across both sources is the
 * point: neither side alone can say which of them dropped it.
 *
 * Mirrors routes/system/phoenix-diag.js deliberately (same shape, same bounded
 * best-effort posture) rather than inventing a second convention.
 */
const MAX_BODY_LINES = MAX_CLIENT_LINES;

export default function voiceTraceRouter(configDir) {
  const router = Router();
  const logPath = path.join(configDir, 'voice-trace.log');

  router.post('/', (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const lines = Array.isArray(body.lines) ? body.lines : null;
    if (!lines) {
      return res.status(400).json({ error: 'lines[] required' });
    }
    // The client is asked not to send empty batches; an empty one is still a
    // no-op rather than an error, because a trace endpoint that 400s during an
    // incident is one more thing to debug while debugging.
    const written = traceClientLines(lines.slice(0, MAX_BODY_LINES), {
      ua: typeof body.ua === 'string' ? body.ua.slice(0, 200) : undefined,
    });
    res.json({ ok: true, written });
  });

  // Read the trace back over HTTP -- both sources, newest last. The dashboard
  // console is a cmd.exe window nobody scrolls, and the whole reason this file
  // exists is that evidence which cannot be READ is not evidence.
  router.get('/', (req, res) => {
    const n = Math.min(Number(req.query.n) || 200, 5000);
    let content = '';
    try {
      content = fs.readFileSync(logPath, 'utf8');
    } catch {
      return res.json({ lines: [] });
    }
    res.json({ lines: content.split('\n').filter(Boolean).slice(-n) });
  });

  router.delete('/', (_req, res) => {
    try { fs.writeFileSync(logPath, ''); } catch { /* ignore */ }
    res.json({ ok: true });
  });

  return router;
}
