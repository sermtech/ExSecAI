/** A request this slow also goes to `onSlow` (the health log, from index.js). */
export const SLOW_REQUEST_MS = 2000;

/**
 * Express middleware that logs each request with method, path, status, and duration.
 * Skips noisy paths (health checks, static assets).
 *
 * The path is the FULL path, read when the request arrives: `req.path` read at
 * `finish` is relative to whichever router handled it, which is why the console
 * was full of `[REQ] POST / 200 8385ms` with no way to tell which route it was.
 *
 * A request at or over `slowMs` is also handed to `onSlow` with its START time,
 * so it can be laid against the `[Stall]` that delayed it (2026-10-07: the
 * console lines carry no timestamp and live only in dashboard-console.log).
 *
 * @param {{ slowMs?: number,
 *   onSlow?: (r: {method:string, path:string, status:number, ms:number, startedAt:string, line:string}) => void,
 *   log?: (line: string) => void }} [opts]
 */
export function requestLogger({ slowMs = SLOW_REQUEST_MS, onSlow = () => {}, log = console.log } = {}) {
  const SKIP = new Set(['/', '/favicon.ico']);
  return (req, res, next) => {
    if (SKIP.has(req.path) || req.path.startsWith('/assets/')) {
      return next();
    }
    const start = Date.now();
    const fullPath = req.originalUrl.split('?')[0];
    res.on('finish', () => {
      const ms = Date.now() - start;
      const status = res.statusCode;
      const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
      const prefix = level === 'error' ? '[REQ ERROR]' : level === 'warn' ? '[REQ WARN]' : '[REQ]';
      log(`${prefix} ${req.method} ${fullPath} ${status} ${ms}ms`);
      if (ms >= slowMs) {
        const startedAt = new Date(start).toISOString();
        onSlow({
          method: req.method, path: fullPath, status, ms, startedAt,
          line: `[SlowReq] ${req.method} ${fullPath} ${status} ${ms}ms started=${startedAt}`,
        });
      }
    });
    next();
  };
}
