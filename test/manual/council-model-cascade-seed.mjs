/**
 * Seed a THROWAWAY data root with one council whose seats exercise every tier
 * of the model cascade, so changing the COUNCIL model has something to prove.
 *
 * Writes only under the OS temp dir; never D:\ExSecAI-Data.
 *
 *   node --import tsx/esm test/manual/council-model-cascade-seed.mjs [root]
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createCouncil } from '../../scripts/dashboard/server/lib/council/council-store.js';

const root = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'council-'));
for (const d of ['COUNCILS', 'CONFIG', 'MEMORY', 'TASKS']) {
  fs.mkdirSync(path.join(root, d), { recursive: true });
}

// A settings default, so the bottom tier of the cascade is a real named model
// rather than "harness default" -- otherwise the seat rows cannot distinguish
// "inherited the council" from "fell all the way through".
const settingsPath = path.join(root, 'CONFIG', 'advanced-settings.json');
const settings = fs.existsSync(settingsPath)
  ? JSON.parse(fs.readFileSync(settingsPath, 'utf8')) : {};
settings.default_model = 'zen_bridge/settings-default-model';
fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));

createCouncil(root, {
  name: 'Cascade Rig',
  question: 'Does changing the council model reach the seats?',
  workflow: 'full',
  rounds: 1,
  // null = inherit, which is what the header control edits.
  backend: null,
  model: null,
  panel: [
    // Inherits everything: must follow the council model once one is set.
    { label: 'Inheritor', persona: 'follows the council', backend: null, model: null },
    // Pins its own model: must NOT move when the council model changes.
    { label: 'Pinned', persona: 'keeps its own', backend: null, model: 'zen_bridge/seat-pinned-model' },
    // The historical shape: backend ABSENT entirely. normalizeSeat turns that
    // into backend 'pi' (PINNED), while model stays null (inheriting) -- the
    // two fields do NOT default the same way, which is worth seeing on screen.
    { label: 'Legacy', persona: 'absent backend' },
  ],
});

console.log(root);
