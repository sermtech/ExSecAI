/**
 * PUT /api/agents/:name takes the WHOLE agent.md as raw text (`{ content }`). The old
 * `## Section` editing (role / decisionFramework / tone / constraints) is gone; what
 * these tests keep from its history is the byte-exactness it kept losing:
 *
 * - 8 of the 25 live agent files were CRLF and every section of those read back as ''.
 *   A raw write must keep the file's own line endings untouched.
 * - A capital Z once truncated a section body; raw text must round-trip any character.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import agentsRouter from '../scripts/dashboard/server/routes/agent/agents.js';
import { agentText, writePack } from './helpers/agent-pack-fixture.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

function seed(agents) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sections-'));
  const agentsDir = path.join(root, 'AGENTS');
  const memoryDir = path.join(root, 'MEMORY');
  const configDir = path.join(root, 'CONFIG');
  fs.mkdirSync(agentsDir, { recursive: true });
  fs.mkdirSync(memoryDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  for (const [name, text] of Object.entries(agents)) writePack(agentsDir, name, text);
  fs.writeFileSync(path.join(configDir, 'advanced-settings.json'), '{}');

  const app = express();
  app.use(express.json());
  app.use('/api/agents', agentsRouter(agentsDir, {
    homedir: root, configDir, memoryDir, projectRoot: root, skillsDirs: [],
  }));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    read: (n) => fs.readFileSync(path.join(agentsDir, n, 'agent.md'), 'utf8'),
    get: (p) => fetch(base + p),
    put: (p, body) => fetch(base + p, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  };
}

const toCrlf = (t) => t.replace(/\n/g, '\r\n');

test('GET returns a CRLF file byte for byte, and its profile body is not empty', async () => {
  const text = toCrlf(agentText({ persona: 'Covers Zurich and Zambia.' }));
  const s = seed({ sample: text });
  const body = await (await s.get('/api/agents/sample')).json();
  assert.equal(body.content, text);
  assert.deepEqual(body.findings, []);
  assert.match(body.profile.body, /Covers Zurich and Zambia\./);
});

test('PUT of CRLF text writes it byte for byte', async () => {
  const s = seed({ sample: agentText() });
  const next = toCrlf(agentText({ persona: 'Rewritten, with a capital Z for Zurich.' }));
  const res = await s.put('/api/agents/sample', { content: next });
  assert.equal(res.status, 200);
  assert.equal(s.read('sample'), next, 'line endings and every character kept');
  const after = await (await s.get('/api/agents/sample')).json();
  assert.equal(after.content, next);
  assert.match(after.profile.body, /capital Z for Zurich/);
});

test('PUT of LF text writes it byte for byte', async () => {
  const s = seed({ lf: toCrlf(agentText()) });
  const next = agentText({ persona: 'Plain LF body.' });
  await s.put('/api/agents/lf', { content: next });
  assert.equal(s.read('lf'), next);
});

test('PUT keeps the frontmatter exactly as sent', async () => {
  const s = seed({ fm: agentText() });
  const next = agentText({ description: 'A different description.', skills: '' });
  await s.put('/api/agents/fm', { content: next });
  assert.match(s.read('fm'), /^---\ndescription: A different description\.\n/);
  const after = await (await s.get('/api/agents/fm')).json();
  assert.equal(after.profile.frontmatter.description, 'A different description.');
});

test('the old section fields are not an edit any more: a PUT without content is refused', async () => {
  const old = agentText();
  const s = seed({ sample: old });
  const res = await s.put('/api/agents/sample', { role: 'Rewritten role.', tone: 'Brisk.' });
  assert.equal(res.status, 400);
  assert.equal(s.read('sample'), old, 'nothing written');
});
