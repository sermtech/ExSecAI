/**
 * Throwaway static server for a candidate client build, proxying /api and /ws
 * to the real dashboard on 3001 so the variant can be measured like the real
 * thing. Read-only: serves files, never writes.
 *
 *   node test/manual/_perf/serve-variant.mjs <distDir> <port>
 */
import http from 'http';
import fs from 'fs';
import path from 'path';

const DIST = path.resolve(process.argv[2]);
const PORT = Number(process.argv[3] || 3999);

const TYPES = {
  '.js': 'application/javascript; charset=UTF-8',
  '.mjs': 'application/javascript; charset=UTF-8',
  '.css': 'text/css; charset=UTF-8',
  '.html': 'text/html; charset=UTF-8',
  '.json': 'application/json; charset=UTF-8',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
};

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url.startsWith('/api/')) {
    const p = http.request(
      { host: '127.0.0.1', port: 3001, path: req.url, method: req.method, headers: req.headers },
      (up) => { res.writeHead(up.statusCode, up.headers); up.pipe(res); },
    );
    p.on('error', () => { res.writeHead(502); res.end('proxy error'); });
    req.pipe(p);
    return;
  }
  let file = path.join(DIST, url === '/' ? 'index.html' : url);
  if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(DIST, 'index.html');
  }
  const body = fs.readFileSync(file);
  res.writeHead(200, {
    'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
    'Content-Length': body.length,
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Opener-Policy': 'same-origin',
  });
  res.end(body);
});
server.listen(PORT, () => console.log(`serving ${DIST} on http://127.0.0.1:${PORT}`));
