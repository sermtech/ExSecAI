/**
 * The model catalog is built ONCE at server boot, and a provider whose model
 * list arrives over the network is therefore frozen at whatever the network
 * said in that second.
 *
 * Measured on the owner's machine 2026-09-16: the dashboard started at
 * 11:31:02 and the OCBridge hub it discovers models from started at 11:31:14.
 * The `hub-auto-discovery` pi extension fetches `localhost:8765/v1/models`
 * with a 3s abort and registers NOTHING on failure, so the registry kept the
 * single static placeholder from models.json while the bridge went on serving
 * 212 models. `pi`, relaunched per invocation, saw all 212; the dashboard --
 * a long-lived process with no invalidation path -- showed one, for a day.
 *
 * These tests pin the refresh that makes that recoverable without a restart.
 * The SDK is never built here: both seams are injected, so nothing touches the
 * real ~/.pi, spawns a session, or reaches the network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  initModelCatalog,
  refreshModelCatalog,
  getAllModels,
} from '../scripts/core/model-catalog.js';
import modelsRouter from '../scripts/dashboard/server/routes/system/models.js';

/** A buildInfra seam returning a registry over a fixed model list. */
function fakeInfra(models) {
  return async () => ({
    modelRegistry: {
      getAll: () => models,
      getAvailable: () => models.filter((m) => m.available !== false),
      find: () => null,
    },
  });
}

const PLACEHOLDER = [
  { provider: 'hub', id: 'pool:free-coder', name: 'Hub pool: free-coder', api: 'openai-fixed' },
];

const BRIDGE_UP = [
  ...PLACEHOLDER,
  { provider: 'hub', id: 'gpt-5.2', name: 'GPT-5.2', api: 'openai-fixed' },
  { provider: 'hub', id: 'glm4.7', name: 'GLM 4.7', api: 'openai-fixed' },
];

async function withServer(router, fn) {
  const app = express();
  app.use(express.json());
  app.use('/api/models', router);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const hubCount = () => getAllModels().filter((m) => m.provider === 'hub').length;

test('refresh picks up a provider that only became reachable after boot', async () => {
  await initModelCatalog('/fake-root', { buildInfra: fakeInfra(PLACEHOLDER) });
  assert.equal(hubCount(), 1, 'boot ran while the bridge was down');

  await refreshModelCatalog('/fake-root', {
    buildInfra: fakeInfra(BRIDGE_UP),
    clearCache: () => {},
  });

  assert.equal(hubCount(), 3, 'the bridge is up now and the catalog says so');
});

test('the shared SDK infra cache is cleared BEFORE the registry is rebuilt', async () => {
  // The picker reads this singleton (built by the UNCACHED initSDKInfra) while
  // every agent session resolves its model through getSharedSDKInfra's cache
  // (agent-bootstrap.js:84). Rebuilding only the singleton would list models
  // that every new session then fails to resolve -- two copies of the same
  // list, disagreeing. Clearing first also covers a session created mid-rebuild.
  const order = [];
  await refreshModelCatalog('/fake-root', {
    clearCache: () => order.push('clear'),
    buildInfra: async () => {
      order.push('build');
      return { modelRegistry: { getAll: () => [], getAvailable: () => [] } };
    },
  });
  assert.deepEqual(order, ['clear', 'build']);
});

test('refresh reports what it found, so a caller can prove it worked', async () => {
  const result = await refreshModelCatalog('/fake-root', {
    buildInfra: fakeInfra([
      { provider: 'hub', id: 'a', name: 'A', api: 'x' },
      { provider: 'hub', id: 'b', name: 'B', api: 'x', available: false },
    ]),
    clearCache: () => {},
  });
  assert.deepEqual(result, { all: 2, available: 1 });
});

test('POST /api/models/refresh rebuilds and answers with the new counts', async () => {
  let calls = 0;
  const router = modelsRouter('/fake-root', {
    refresh: async () => {
      calls++;
      return { all: 212, available: 212 };
    },
  });
  await withServer(router, async (base) => {
    const res = await fetch(`${base}/api/models/refresh`, { method: 'POST' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { all: 212, available: 212 });
  });
  assert.equal(calls, 1, 'the route actually refreshed rather than answering from cache');
});

test('a refresh that throws answers 500, never a stale 200', async () => {
  const router = modelsRouter('/fake-root', {
    refresh: async () => {
      throw new Error('bridge unreachable');
    },
  });
  await withServer(router, async (base) => {
    const res = await fetch(`${base}/api/models/refresh`, { method: 'POST' });
    assert.equal(res.status, 500);
  });
});

test('GET keeps its auth-filtered default and its ?all=true escape hatch', async () => {
  const router = modelsRouter('/fake-root', {
    getAll: () => BRIDGE_UP,
    getAvailable: () => PLACEHOLDER,
  });
  await withServer(router, async (base) => {
    const dflt = await (await fetch(`${base}/api/models`)).json();
    assert.equal(dflt.models.length, 1);
    const all = await (await fetch(`${base}/api/models?all=true`)).json();
    assert.equal(all.models.length, 3);
  });
});
