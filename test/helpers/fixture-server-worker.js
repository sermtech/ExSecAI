/**
 * Standalone fixture server that runs in a child process.
 * Started via fork() from playwright-cli-harness.js.
 * Communicates the listening port back to the parent via IPC.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(__dirname, '..', 'fixtures', 'html');

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost`);

  // Dynamic page for reload testing
  if (url.pathname === '/dynamic') {
    const body = `<html><body><div id="ts">${Date.now()}</div></body></html>`;
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Connection': 'close',
    });
    res.end(body);
    return;
  }

  // API echo endpoint for network interception testing
  if (url.pathname === '/api/data') {
    const body = JSON.stringify({ real: true, time: Date.now() });
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      'Connection': 'close',
    });
    res.end(body);
    return;
  }

  // Echo the request headers back (extra-HTTP-header testing)
  if (url.pathname === '/echo-headers') {
    const body = JSON.stringify(req.headers);
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      'Connection': 'close',
    });
    res.end(body);
    return;
  }

  // HTTP Basic auth endpoint (credentials testing): user / pass
  if (url.pathname === '/auth') {
    const expected = 'Basic ' + Buffer.from('user:pass').toString('base64');
    const ok = req.headers.authorization === expected;
    const body = ok ? 'authorized' : 'unauthorized';
    res.writeHead(ok ? 200 : 401, {
      'Content-Type': 'text/plain',
      'Content-Length': Buffer.byteLength(body),
      'Connection': 'close',
      ...(ok ? {} : { 'WWW-Authenticate': 'Basic realm="test"' }),
    });
    res.end(body);
    return;
  }

  // Redirect endpoint for wait --url testing
  if (url.pathname === '/redirect') {
    res.writeHead(302, { 'Location': '/success' });
    res.end();
    return;
  }
  if (url.pathname === '/success') {
    const body = '<html><body><div id="done">Done</div></body></html>';
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Connection': 'close',
    });
    res.end(body);
    return;
  }

  // Serve static fixture files
  const filePath = path.join(FIXTURES_DIR, url.pathname.slice(1));
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath);
    const contentTypes = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript',
      '.css': 'text/css',
      '.png': 'image/png',
      '.txt': 'text/plain',
      '.zip': 'application/zip',
    };
    const content = fs.readFileSync(filePath);
    res.writeHead(200, {
      'Content-Type': contentTypes[ext] || 'text/plain',
      'Content-Length': content.length,
      'Connection': 'close',
    });
    res.end(content);
    return;
  }

  const notFound = 'Not Found';
  res.writeHead(404, {
    'Content-Type': 'text/plain',
    'Content-Length': Buffer.byteLength(notFound),
    'Connection': 'close',
  });
  res.end(notFound);
});

server.listen(0, '0.0.0.0', () => {
  const addr = server.address();
  // Send port to parent via IPC
  process.send({ type: 'listening', port: addr.port });
});

// Listen for shutdown signal from parent
process.on('message', (msg) => {
  if (msg && msg.type === 'shutdown') {
    server.close(() => {
      process.exit(0);
    });
    // Force exit after 3s if server doesn't close
    setTimeout(() => process.exit(0), 3000);
  }
});

// Exit cleanly if parent disconnects
process.on('disconnect', () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000);
});
