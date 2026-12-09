/**
 * Live proof for POST /api/models/refresh.
 *
 * Mounts the REAL models router with NO injection on a throwaway express app,
 * so the whole chain runs: refreshModelCatalog -> clearSDKInfraCache ->
 * initSDKInfra -> DefaultResourceLoader -> the global pi extensions -> the
 * hub-auto-discovery fetch against OCBridge. The unit tests inject both seams
 * and therefore prove none of that.
 *
 * It writes nothing: no DATA_ROOT, no dashboard process, no config. It only
 * reads CODE_ROOT and ~/.pi, and it never starts an agent session.
 *
 * Run (repo root):  node --import tsx/esm test/manual/model-refresh-live.mjs
 *
 * Expected: boot counts and refresh counts both non-zero, and the refresh
 * reports at least as many models as the boot build.
 */
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { initModelCatalog } from '../../scripts/core/model-catalog.js';
import modelsRouter from '../../scripts/dashboard/server/routes/system/models.js';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function byProvider(models) {
  const counts = {};
  for (const m of models) counts[m.provider] = (counts[m.provider] || 0) + 1;
  return counts;
}

const app = express();
app.use('/api/models', modelsRouter(CODE_ROOT));
const server = await new Promise((r) => {
  const s = app.listen(0, '127.0.0.1', () => r(s));
});
const base = `http://127.0.0.1:${server.address().port}/api/models`;

let failures = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} - ${label}${detail ? ` (${detail})` : ''}`);
  if (!ok) failures++;
};

try {
  console.log('[1/3] building the catalog the way the server does at boot...');
  const t0 = Date.now();
  await initModelCatalog(CODE_ROOT);
  const boot = (await (await fetch(base)).json()).models;
  console.log(`      boot build took ${Date.now() - t0}ms`);
  console.log(`      providers: ${JSON.stringify(byProvider(boot))}`);
  check('boot build returns models', boot.length > 0, `${boot.length} available`);

  console.log('[2/3] POST /refresh (the new endpoint, real rebuild)...');
  const t1 = Date.now();
  const res = await fetch(`${base}/refresh`, { method: 'POST' });
  const counts = await res.json();
  const elapsed = Date.now() - t1;
  check('refresh answers 200', res.status === 200, `status ${res.status}`);
  check('refresh reports counts', Number.isInteger(counts.all) && Number.isInteger(counts.available),
    JSON.stringify(counts));
  check('refresh found at least as many as boot', counts.available >= boot.length,
    `${counts.available} >= ${boot.length}`);
  console.log(`      rebuild took ${elapsed}ms -- this is the blocked-event-loop cost`);

  console.log('[3/3] GET after refresh reflects the rebuilt registry...');
  const after = (await (await fetch(base)).json()).models;
  const providers = byProvider(after);
  console.log(`      providers: ${JSON.stringify(providers)}`);
  check('GET count matches what refresh reported', after.length === counts.available,
    `${after.length} vs ${counts.available}`);

  const hub = providers.hub ?? 0;
  console.log(`\nhub provider: ${hub} model(s).`);
  console.log(hub > 1
    ? '  OCBridge was reachable during the rebuild -- discovery ran.'
    : '  Only the models.json placeholder. Check the bridge on localhost:8765.');
} finally {
  await new Promise((r) => server.close(r));
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
