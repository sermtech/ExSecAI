/**
 * Lightweight workspace bootstrapper.
 * Ensures required directories AND minimum viable config exist so the server
 * and supervisor work out-of-box on a fresh (empty) data root -- no manual file
 * copying. Existing files are NEVER overwritten.
 *
 * This is one of the two sanctioned data-path definition sites (the other is
 * workspace-context.js). New data dirs are added here.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { DEFAULT_SETTINGS } from './default-settings.js';

const _here = path.dirname(fileURLToPath(import.meta.url));
// Version-controlled workflow brief templates, shipped with the code. The
// dashboard's template picker reads DATA_ROOT/WORKFLOWS/.templates -- which is
// empty on a fresh data-root-separated install -- so these are seeded there.
// This is the tracked source; WORKFLOWS/ itself is gitignored local data.
const WORKFLOW_TEMPLATE_SRC = path.join(_here, '..', 'supervisor', 'templates', 'workflow-briefs');

// Directory tree a data root needs to start without crashing.
// EXPORTED because `scripts/migrate-data-root.js` must carry every top-level
// name in this list; `test/data-root-item-drift.test.js` compares the two.
export const DATA_DIRS = [
  'TASKS/GENERAL',
  'TASKS/PROMPTS',
  'TASKS/SELF',
  'MEMORY/daily',
  'MEMORY/knowledge',
  'MEMORY/locks',
  'AGENTS',
  'CONFIG',
  'CONFIG/voice-cues',
  'CONFIG/wake-heads',
  'CHAT-SESSIONS',
  'LIVE-ASSIST-SESSIONS',
  'RALPH',
  'DOWNLOADS',
  'UPLOADS',
  'COUNCILS',
  // Rooms: `ROOMS/<slug>/` = room.md + messages.jsonl + outcome.md (core/room-store.js).
  'ROOMS',
  'CAPTURES',
  'TERMINALS',
  // Chat capability cards (`CAPABILITIES/cards.json`, lib/capabilities/card-store.js).
  'CAPABILITIES',
  'WORKFLOWS/.templates',
  // Hand-authored automations: `AUTOMATIONS/<name>.ts`, each a module exporting
  // `defineAutomation(...)`. User data, beside TASKS/ and WORKFLOWS/, never code.
  // The two scaffolding files a data root needs to import one (`package.json`
  // declaring ESM and the generated `engine.ts` shim) are written by
  // `scripts/supervisor/automation-module.js`, not here: they depend on where
  // CODE_ROOT is, and a seeder that never overwrites could not keep them current.
  'AUTOMATIONS',
];

// Minimum viable config seeded only when absent. A fresh root must never carry
// secrets or enable a channel -- channels start disabled.
const CONFIG_SEEDS = {
  'advanced-settings.json': () => DEFAULT_SETTINGS,
  'channels-config.json': () => ({
    telegram: { enabled: false },
    whatsapp: { enabled: false },
  }),
  'projects-config.json': () => ({
    PROMPTS: { enabled: true, order: 0 },
    GENERAL: { enabled: true, order: 999 },
    SELF: { enabled: true, order: 1000 },
  }),
};

/**
 * The dashboard's local token file (rewritten at every boot, see core/local-token.js).
 * Same-box callers send its content as `x-exsecai-local-token` so they pass the
 * dashboard's Basic auth. The ONE definition of this path; `ctx.localTokenPath` mirrors it.
 *
 * @param {string} root - The workspace (data) root directory
 * @returns {string}
 */
export function localTokenPath(root) {
  return path.join(root, 'CONFIG', '.local-token');
}

/**
 * Ensure the workspace at `root` has the minimum directory structure and config
 * needed for the server and supervisor to start. Never clobbers existing files.
 *
 * @param {string} root - The workspace (data) root directory
 */
export function ensureWorkspace(root) {
  for (const d of DATA_DIRS) {
    const fullPath = path.join(root, d);
    if (!fs.existsSync(fullPath)) {
      fs.mkdirSync(fullPath, { recursive: true });
    }
  }

  const configDir = path.join(root, 'CONFIG');
  for (const [file, build] of Object.entries(CONFIG_SEEDS)) {
    const target = path.join(configDir, file);
    if (!fs.existsSync(target)) {
      fs.writeFileSync(target, JSON.stringify(build(), null, 2));
    }
  }

  seedWorkflowTemplates(root);
}

/**
 * Copy the shipped workflow brief templates into DATA_ROOT/WORKFLOWS/.templates,
 * per file, never clobbering one the user has edited. Idempotent: a template the
 * user deleted is restored on the next boot (matching the "self-seeds a fresh
 * root" contract); one they edited is left alone.
 *
 * @param {string} root - The workspace (data) root directory
 */
export function seedWorkflowTemplates(root) {
  if (!fs.existsSync(WORKFLOW_TEMPLATE_SRC)) return; // no shipped templates -> nothing to seed
  const dest = path.join(root, 'WORKFLOWS', '.templates');
  fs.mkdirSync(dest, { recursive: true });
  for (const file of fs.readdirSync(WORKFLOW_TEMPLATE_SRC)) {
    if (!file.endsWith('.md')) continue;
    const target = path.join(dest, file);
    if (!fs.existsSync(target)) {
      fs.copyFileSync(path.join(WORKFLOW_TEMPLATE_SRC, file), target);
    }
  }
}
