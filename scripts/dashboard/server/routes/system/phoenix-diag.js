import { Router } from 'express';
import fsp from 'fs/promises';
import path from 'path';

/**
 * Diagnostic beacon sink for the Hey Phoenix voice agent. The client POSTs a
 * small JSON snapshot (audio flowing? AudioContext state? wake model loaded?
 * scores? errors?) every couple of seconds while Phoenix is on. This exists so
 * an iPhone -- whose JS console is invisible without a Mac -- can self-report
 * why voice fails. Appends JSON lines to CONFIG/phoenix-diag.log (gitignored).
 * All file I/O is async and the writes run through one promise chain: the beacon
 * fires from every phone every couple of seconds, so a sync call here blocks the
 * event loop, and the chain keeps a truncate from interleaving with an append.
 */
const MAX_BODY_BYTES = 8 * 1024;
const MAX_LOG_BYTES = 1024 * 1024; // rotate (truncate) past ~1MB

export default function phoenixDiagRouter(configDir) {
  const router = Router();
  const logPath = path.join(configDir, 'phoenix-diag.log');

  // One chain for every mutation of the log. A failed link must not poison the
  // next one, so the stored tail swallows the error the caller still receives.
  let chain = Promise.resolve();
  const enqueue = (task) => {
    const run = chain.then(task);
    chain = run.catch(() => {});
    return run;
  };

  const append = (line) => enqueue(async () => {
    // Truncate a runaway log instead of growing without bound.
    const st = await fsp.stat(logPath).catch(() => null);
    if (st && st.size > MAX_LOG_BYTES) await fsp.writeFile(logPath, '');
    await fsp.appendFile(logPath, line + '\n');
  });

  router.post('/', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const line = JSON.stringify({ at: new Date().toISOString(), ...body });
    if (line.length > MAX_BODY_BYTES) {
      return res.status(413).json({ error: 'diagnostic payload too large' });
    }
    try {
      await append(line);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
    res.json({ ok: true });
  });

  // Read back the last N lines (so the log can be fetched over HTTP too).
  router.get('/', async (req, res) => {
    const n = Math.min(Number(req.query.n) || 100, 1000);
    let content = '';
    try {
      content = await fsp.readFile(logPath, 'utf8');
    } catch {
      return res.json({ lines: [] });
    }
    const lines = content.split('\n').filter(Boolean).slice(-n);
    res.json({ lines });
  });

  // Clear the log (so a fresh test starts clean).
  router.delete('/', async (_req, res) => {
    await enqueue(() => fsp.writeFile(logPath, '')).catch(() => { /* ignore */ });
    res.json({ ok: true });
  });

  return router;
}
