/**
 * LIVE-SERVER integration smoke for voice terminal control
 * (docs/plans/2026-08-28-voice-terminal-control-design.md).
 *
 * Runs against a RUNNING dashboard (default port 3001): it creates its own
 * terminal in General over REST (POST /api/terminal/projects/general/terminals
 * -- a socket only attaches, it never creates), attaches over /ws/terminal,
 * drives the REST trio against it, and closes it. Every terminal is registered,
 * so the server's TERMINALS/registry.json is written and then cleaned by the
 * close; the voice target is restored to what it was. Point it at a server on
 * a throwaway data root, never the live one.
 *
 * The execution assertion is the output-differs-from-source probe from
 * test/terminal-voice-input.test.js: `echo ('IN'+'TEG')` prints INTEG, a
 * string that appears nowhere in what was typed, so "did it run" is decidable
 * from the read-back without parsing prompts.
 *
 * Usage: node test/manual/voice-terminal-rest-smoke.mjs [--port 3001]
 */
import WebSocket from 'ws';

const portArg = process.argv.indexOf('--port');
const PORT = portArg > -1 ? Number(process.argv[portArg + 1]) : 3001;
const ORIGIN = `http://127.0.0.1:${PORT}`;

const results = [];
let failed = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, path, body) {
  const res = await fetch(`${ORIGIN}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}

async function waitFor(fn, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) return null;
    await sleep(300);
  }
}

// Remember the target so the smoke leaves the machine as it found it.
const before = await api('GET', '/api/terminal/sessions');
const priorTarget = before.body?.voiceTargetSessionId ?? null;

// ---- create a terminal over REST, then attach to it -----------------------
const SMOKE_NAME = 'vt-smoke';
const created = await api('POST', '/api/terminal/projects/general/terminals', { name: SMOKE_NAME });
const sessionId = created.status === 201 ? created.body.id : null;
check('POST created a terminal', !!sessionId, `${created.status} ${sessionId ?? JSON.stringify(created.body)}`);
const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/terminal`);
await new Promise((resolve, reject) => {
  ws.on('open', () => {
    ws.send(JSON.stringify({ type: 'attach', sessionId, cols: 100, rows: 28 }));
  });
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'connected') resolve();
    if (msg.type === 'error') reject(new Error(msg.error));
  });
  ws.on('error', reject);
  setTimeout(() => reject(new Error('attach timed out')), 15000);
});
check('WS attached to it', true, sessionId ?? '');

try {
  // ---- target by SPOKEN name ----------------------------------------------
  let r = await api('PUT', '/api/terminal/voice-target', { name: SMOKE_NAME });
  check('PUT /voice-target by name resolves the session', r.status === 200 && r.body.sessionId === sessionId);

  r = await api('GET', '/api/terminal/sessions');
  check('GET /sessions reports the target', r.body.voiceTargetSessionId === sessionId);

  // Wait for the shell prompt before typing at it.
  const prompted = await waitFor(async () => {
    const read = await api('GET', '/api/terminal/voice-read');
    return read.status === 200 && /PS .*>/.test(read.body.text || '') ? read.body.text : null;
  });
  check('voice-read sees the PowerShell prompt', !!prompted);

  // ---- terminal (type only): a CR in dictation cannot execute --------------
  r = await api('POST', '/api/terminal/input', { text: "echo ('IN'+'TEG')\rjunk" });
  check('POST /input types sanitised text against the target', r.status === 200 && r.body.sessionId === sessionId);
  await waitFor(async () => (await api('GET', '/api/terminal/voice-read')).body?.text?.includes('junk'));
  let read = await api('GET', '/api/terminal/voice-read');
  check('the embedded CR did NOT execute', !(read.body.text || '').includes('INTEG'),
    JSON.stringify((read.body.text || '').slice(-120)));

  // ---- terminalStop shape: ctrl-c abandons the staged junk -----------------
  r = await api('POST', '/api/terminal/input', { key: 'ctrl-c' });
  check('POST /input key ctrl-c accepted', r.status === 200);
  await sleep(400);

  // ---- terminalRun shape: text + enter in ONE request ----------------------
  r = await api('POST', '/api/terminal/input', { text: "echo ('IN'+'TEG')", key: 'enter' });
  check('POST /input text+enter accepted', r.status === 200);
  read = await waitFor(async () => {
    const rr = await api('GET', '/api/terminal/voice-read');
    return (rr.body?.text || '').includes('INTEG') ? rr : null;
  });
  check('key enter EXECUTED and voice-read speaks the output', !!read,
    read ? JSON.stringify(read.body.text.slice(-120)) : 'INTEG never appeared');

  // ---- read bounds come from the live voice.json ---------------------------
  const cfg = await api('GET', '/api/voice');
  const cap = cfg.body?.terminal?.readMaxChars ?? 1500;
  read = await api('GET', '/api/terminal/voice-read');
  check('read-back respects the configured cap', (read.body.text || '').length <= cap,
    `${(read.body.text || '').length} <= ${cap}`);
} finally {
  // ---- cleanup: destroy the PTY, restore the target ------------------------
  if (sessionId) await api('DELETE', `/api/terminal/sessions/${sessionId}`);
  const after = await api('GET', '/api/terminal/sessions');
  check('destroy cleared the voice target', (after.body?.voiceTargetSessionId ?? null) === null
    || after.body?.voiceTargetSessionId === priorTarget);
  if (priorTarget) await api('PUT', '/api/terminal/voice-target', { sessionId: priorTarget });
  try { ws.close(); } catch { /* done */ }
}

console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
