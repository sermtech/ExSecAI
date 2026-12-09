// The dependency rule of the speech architecture, enforced
// (docs/plans/2026-10-29-pocket-tts-rust-engine.md): imports point DOWN only.
//   L0 core/tts-engines.js   imports nothing
//   L1 lib/tts/contract.js   core only
//   L2 policies, local-server-*   L1, other L2, core, node, lib infrastructure -- never an engine or the facade
//   L3 engines/<id>/          L1, L2, core, node, its OWN folder -- never the facade or another engine
//   L4 speech-service.js      L1 and core -- never an engine (engines are injected)
// A small stand-in for the dependency-cruiser rule the 2026-09-09 audit recommends.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TTS = path.join(ROOT, 'scripts', 'dashboard', 'server', 'lib', 'tts');

function importsOf(file) {
  const src = fs.readFileSync(file, 'utf8');
  return [...src.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+'([^']+)'/gm)].map((m) => m[1])
    .filter((spec) => spec.startsWith('.'))
    .map((spec) => path.relative(TTS, path.resolve(path.dirname(file), spec)).replace(/\\/g, '/'));
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith('.js') ? [path.join(dir, d.name)] : []);
}

const rel = (f) => path.relative(TTS, f).replace(/\\/g, '/');
const isCore = (t) => t.startsWith('../../../../core/');
const isEngine = (t) => t.startsWith('engines/');
const isFacade = (t) => t === 'speech-service.js';

test('core/tts-engines.js imports nothing', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'core', 'tts-engines.js'), 'utf8');
  assert.equal(/^\s*import\s/m.test(src), false);
});

test('every lib/tts module imports only from the layers below it', () => {
  const files = walk(TTS);
  assert.ok(files.length >= 10, `found the modules (${files.length})`);
  const violations = [];
  for (const file of files) {
    const me = rel(file);
    for (const t of importsOf(file)) {
      let ok;
      if (me === 'contract.js') ok = isCore(t);
      else if (me === 'speech-service.js') ok = isCore(t) || t === 'contract.js';
      else if (me.startsWith('engines/')) {
        const own = me.split('/').slice(0, me.includes('/pocket/') ? 2 : 1).join('/');
        ok = !isFacade(t) && (!isEngine(t) || t.startsWith(`${own}/`) || t === me);
      } else ok = !isFacade(t) && !isEngine(t); // L2: policies and local-server-*
      if (!ok) violations.push(`${me} -> ${t}`);
    }
  }
  assert.deepEqual(violations, []);
});

test('the rule can fail: an upward import is caught', () => {
  // Proves the matcher reads real import lines (an instrument that cannot fail is not evidence).
  const probe = path.join(TTS, 'policies', '__layering_probe.js');
  fs.writeFileSync(probe, "import { createSpeechService } from '../speech-service.js';\n");
  try {
    assert.deepEqual(importsOf(probe), ['speech-service.js']);
  } finally {
    fs.rmSync(probe);
  }
});
