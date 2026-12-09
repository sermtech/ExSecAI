/**
 * Shared harness for the Phase 3 automation API tests
 * (`test/automation-builder-*.test.js`): a throwaway data root, the real router on a
 * random port, and small fetch helpers. NEVER the live data root.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';

import automationsRouter from '../../scripts/dashboard/server/routes/orchestration/automations.js';
import { resolveAutomationSplitDir, resolveAutomationsDir } from '../../scripts/core/automation-paths.js';

export const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const servers = [];

/** Close every server this file started. Call from `after()` in each test file. */
export function closeServers() {
  for (const s of servers) s.close();
}

/** A throwaway data root with AUTOMATIONS/ and TASKS/, removed after the test. */
export function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-api-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(resolveAutomationsDir(root), { recursive: true });
  fs.mkdirSync(path.join(root, 'TASKS'), { recursive: true });
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  return root;
}

/** Write a split automation by hand. */
export function seedSplit(root, name, graph, bodies) {
  const dir = resolveAutomationSplitDir(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), typeof graph === 'string' ? graph : JSON.stringify(graph), 'utf8');
  if (bodies !== undefined) fs.writeFileSync(path.join(dir, 'bodies.ts'), bodies, 'utf8');
  return dir;
}

/** A typed-only graph: trigger -> notify. Loads with no bodies.ts. */
export const NOTIFY_GRAPH = (id = 'demo') => ({
  id,
  label: 'Demo automation',
  uses: [],
  nodes: [
    { id: 'wake', kind: 'trigger' },
    { id: 'tell', kind: 'step', type: 'notify', config: { text: 'hello', key: 'k' } },
  ],
  edges: [{ from: 'wake', to: 'tell' }],
});

/** The router on a random port over `root`, with `get/put/post` helpers that return the Response. */
export function serve(root, options = {}) {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/automations', automationsRouter(root, CODE_ROOT, options));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}/api/automations`;
  const send = (method) => (p, body) => fetch(`${base}${p}`, {
    method,
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  return { root, base, get: send('GET'), put: send('PUT'), post: send('POST') };
}

/** Write a task file under TASKS/ and return its absolute path. */
export function seedTask(root, rel, fields, body = 'Run.') {
  const file = path.join(root, 'TASKS', rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `# ${rel}\n\n${Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${body}\n`, 'utf8');
  return file;
}

/** Register a TASKS/ subfolder as a project, the way the projects route does. */
export function registerProject(root, name, enabled = true) {
  const file = path.join(root, 'CONFIG', 'projects-config.json');
  const config = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { General: { enabled: true, order: 0 } };
  config[name] = { enabled, order: 5 };
  fs.writeFileSync(file, JSON.stringify(config), 'utf8');
}
