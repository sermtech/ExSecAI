import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makePerSessionResourceLoader, clearSDKInfraCache } from '../scripts/core/pi-sdk-adapter.js';

// A minimal fake implementing the ResourceLoader interface the SDK consumes.
function fakeLoader() {
  const calls = { extendResources: 0, reload: 0 };
  return {
    calls,
    getExtensions: () => ({ extensions: ['ext'], errors: [] }),
    getSkills: () => ({ skills: [{ name: 'skillA' }], diagnostics: [] }),
    getPrompts: () => ({ prompts: ['p'], diagnostics: [] }),
    getThemes: () => ({ themes: ['t'], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [{ path: 'a', content: 'c' }] }),
    getSystemPrompt: () => 'BASE SYSTEM',
    getAppendSystemPrompt: () => ['BASE APPEND'],
    extendResources: () => { calls.extendResources++; },
    reload: async () => { calls.reload++; },
  };
}

test('makePerSessionResourceLoader returns the base loader unchanged when no override', () => {
  const base = fakeLoader();
  const wrapped = makePerSessionResourceLoader(base, undefined);
  assert.equal(wrapped, base, 'no override -> identity (no allocation, no delegate)');
});

test('delegate applies the override to the cached base append exactly once', () => {
  const base = fakeLoader();
  let overrideCalls = 0;
  const override = (baseAppend) => {
    overrideCalls++;
    return [...baseAppend, 'PER SESSION CONTEXT'];
  };
  const wrapped = makePerSessionResourceLoader(base, override);

  // Override applied once at construction (mirrors reload()'s single computation).
  assert.equal(overrideCalls, 1);

  // getAppendSystemPrompt returns the overridden value, and repeated reads do NOT
  // re-invoke the override (it is precomputed).
  assert.deepEqual(wrapped.getAppendSystemPrompt(), ['BASE APPEND', 'PER SESSION CONTEXT']);
  wrapped.getAppendSystemPrompt();
  wrapped.getAppendSystemPrompt();
  assert.equal(overrideCalls, 1, 'override is not re-invoked per getAppendSystemPrompt call');
});

test('delegate forwards every other ResourceLoader method to the base loader', () => {
  const base = fakeLoader();
  const wrapped = makePerSessionResourceLoader(base, (b) => [...b, 'X']);

  assert.deepEqual(wrapped.getExtensions(), { extensions: ['ext'], errors: [] });
  assert.deepEqual(wrapped.getSkills(), { skills: [{ name: 'skillA' }], diagnostics: [] });
  assert.deepEqual(wrapped.getPrompts(), { prompts: ['p'], diagnostics: [] });
  assert.deepEqual(wrapped.getThemes(), { themes: ['t'], diagnostics: [] });
  assert.deepEqual(wrapped.getAgentsFiles(), { agentsFiles: [{ path: 'a', content: 'c' }] });
  assert.equal(wrapped.getSystemPrompt(), 'BASE SYSTEM');

  wrapped.extendResources(['p1']);
  assert.equal(base.calls.extendResources, 1, 'extendResources delegates to base');
});

test('delegate.reload() delegates to the base loader (does not rebuild a new loader)', async () => {
  const base = fakeLoader();
  const wrapped = makePerSessionResourceLoader(base, (b) => [...b, 'X']);
  await wrapped.reload();
  assert.equal(base.calls.reload, 1);
});

test('clearSDKInfraCache is callable and idempotent', () => {
  assert.doesNotThrow(() => clearSDKInfraCache());
  assert.doesNotThrow(() => clearSDKInfraCache());
});
