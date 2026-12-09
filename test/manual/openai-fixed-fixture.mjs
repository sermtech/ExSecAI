#!/usr/bin/env node
/**
 * Fixture check for the openai-fixed pi extension, runnable against ANY pi CLI
 * (invoke it as `node <cli.js>`: no shell, so prompts with spaces stay one argument).
 *
 * A fake OpenAI-compatible server replays the malformed streams each fix exists
 * for; pi runs against an ISOLATED agent dir (PI_CODING_AGENT_DIR) holding only
 * the repo copy of the extension, so the owner's ~/.pi/agent is never touched.
 *
 *   node test/manual/openai-fixed-fixture.mjs node %APPDATA%/npm/node_modules/@earendil-works/pi-coding-agent/dist/cli.js
 *   node test/manual/openai-fixed-fixture.mjs node node_modules/@mariozechner/pi-coding-agent/dist/cli.js
 *
 * Scenarios (chosen by the prompt text, asserted on pi's final reply):
 *   S0 plain text reply                      -> extension routes at all
 *   S1 tool call + finish_reason "eos_token" -> Fix 1 recovers, tool runs
 *   S3 Qwen XML tool call inside text        -> Fix 3 extracts, tool runs
 *   S4 leaked "<think>...</think>" block     -> Fix 4 strips it
 *   S6 orphaned leading "</think>"           -> Fix 4 strips it
 *   (Fix 4 does NOT claim text-then-</think> with no opening tag; not tested.)
 *   S5 tool schema with `items: true`        -> Fix 5 rewrites it before sending
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// pi runs from a temp cwd, so a relative script path must be made absolute here.
const cli = process.argv.slice(2).map((a) => (fs.existsSync(a) ? path.resolve(a) : a));
if (cli.length === 0) {
  console.error('usage: openai-fixed-fixture.mjs <pi command...>');
  process.exit(2);
}
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const extSrc = path.join(repoRoot, '.pi', 'extensions', 'openai-fixed', 'index.ts');

function sse(res, chunks, finish) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const base = { id: 'fx', object: 'chat.completion.chunk', created: 0, model: 'm' };
  for (const delta of chunks) {
    res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
  }
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`);
  res.end('data: [DONE]\n\n');
}

const textOf = (m) => typeof m?.content === 'string' ? m.content
  : (m?.content || []).map((p) => p.text || '').join('');

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const j = JSON.parse(body);
    if (process.env.FX_VERBOSE) console.log('[fixture] request', req.url, j.messages.length, 'messages');
    const first = textOf(j.messages.find((m) => m.role === 'user'));
    const scenario = (first.match(/\bS\d\b/) || ['S0'])[0];
    const afterTool = j.messages.some((m) => m.role === 'tool');
    if (afterTool) return sse(res, [{ role: 'assistant', content: `FINAL-${scenario}` }], 'stop');
    switch (scenario) {
      case 'S1':
        return sse(res, [
          { role: 'assistant', content: 'Reading.' },
          { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read', arguments: '{"path":"data.txt"}' } }] },
        ], 'eos_token');
      case 'S3':
        return sse(res, [{ role: 'assistant', content: "I'll read it.\n<function=read><parameter=path>data.txt</parameter></function>" }], 'stop');
      case 'S4':
        return sse(res, [{ role: 'assistant', content: '<think>secret reasoning</think>ANSWER-S4' }], 'stop');
      case 'S6':
        return sse(res, [{ role: 'assistant', content: '</think>ANSWER-S6' }], 'stop');
      case 'S5': {
        const dirty = JSON.stringify(j.tools || []).includes('"items":true');
        const has = JSON.stringify(j.tools || []).includes('bool_tool');
        return sse(res, [{ role: 'assistant', content: !has ? 'SCHEMA-MISSING' : dirty ? 'SCHEMA-DIRTY' : 'SCHEMA-CLEAN' }], 'stop');
      }
      default:
        return sse(res, [{ role: 'assistant', content: 'PLAIN-OK' }], 'stop');
    }
  });
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'openai-fixed-fx-'));
const agentDir = path.join(tmp, 'agent');
const work = path.join(tmp, 'work');
fs.mkdirSync(path.join(agentDir, 'extensions', 'openai-fixed'), { recursive: true });
fs.mkdirSync(path.join(agentDir, 'extensions', 'bool-tool'), { recursive: true });
fs.mkdirSync(work, { recursive: true });
fs.copyFileSync(extSrc, path.join(agentDir, 'extensions', 'openai-fixed', 'index.ts'));
fs.writeFileSync(path.join(agentDir, 'extensions', 'bool-tool', 'index.ts'), `
export default function (pi: any) {
  pi.registerTool({
    name: 'bool_tool', label: 'bool_tool', description: 'fixture tool with a boolean subschema',
    parameters: { type: 'object', properties: { xs: { type: 'array', items: true } } },
    execute: async () => ({ content: [{ type: 'text', text: 'ok' }], details: {} }),
  });
}
`);
fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ quietStartup: true, retry: { enabled: false } }));
fs.writeFileSync(path.join(agentDir, 'models.json'), JSON.stringify({
  providers: {
    fixture: {
      baseUrl: `http://127.0.0.1:${port}/v1`, api: 'openai-fixed', apiKey: 'fixture-key',
      models: [{ id: 'm', name: 'fixture', reasoning: false, input: ['text'], contextWindow: 32000, maxTokens: 1000,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    },
  },
}));
fs.writeFileSync(path.join(work, 'data.txt'), 'alpha\nbeta\n');

const cases = [
  ['S0', 'Say S0', (o) => o.includes('PLAIN-OK')],
  ['S1', 'Do S1', (o) => o.includes('FINAL-S1')],
  ['S3', 'Do S3', (o) => o.includes('FINAL-S3')],
  ['S4', 'Do S4', (o) => o.includes('ANSWER-S4') && !o.includes('think>') && !o.includes('secret reasoning')],
  ['S5', 'Do S5', (o) => o.includes('SCHEMA-CLEAN')],
  ['S6', 'Do S6', (o) => o.includes('ANSWER-S6') && !o.includes('think>')],
];

// Async on purpose: the fake server lives in THIS process, so a spawnSync would
// block its event loop and pi would wait forever for a reply.
function runPi(args) {
  return new Promise((resolve) => {
    const child = spawn(cli[0], args, {
      cwd: work, stdio: ['ignore', 'pipe', 'pipe'], // pi -p reads a piped stdin until EOF
      env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => {
      // Kill the whole tree in case pi spawned children of its own.
      if (process.platform === 'win32') spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)]);
      else child.kill('SIGKILL');
    }, 90000);
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, out }); });
  });
}

let failed = 0;
let ran = 0;
for (const [name, prompt, ok] of cases) {
  if (process.env.FX_ONLY && process.env.FX_ONLY !== name) continue;
  ran++;
  const r = await runPi([...cli.slice(1), '--provider', 'fixture', '--model', 'm', '-p', prompt]);
  const out = r.out;
  const pass = r.status === 0 && ok(out);
  if (!pass) failed++;
  if (process.env.FX_VERBOSE) console.log(out);
  const tail = out.split(/\r?\n/).filter((l) => l && !l.includes('Extension loaded')).slice(-2).join(' | ');
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name} (exit ${r.status}) ${tail.slice(0, 160)}`);
}
server.close();
if (!process.env.FX_KEEP) fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `${failed} of ${ran} FAILED` : `all ${ran} passed`);
process.exit(failed ? 1 : 0);
