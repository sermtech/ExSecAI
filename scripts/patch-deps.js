/**
 * Postinstall patch for @mariozechner/pi-ai and @mariozechner/pi-coding-agent
 *
 * As of pi-coding-agent@0.65.0 / pi-ai@0.65.0, all previously needed patches
 * are fixed natively upstream:
 *
 * - Patch 1 (NanoGPT stopReason override): Fixed in pi-ai 0.65.0
 * - Patch 2 (Vendored models.generated.js): No longer needed; 0.65.0 ships current models
 * - Patch 3 (Compaction signal null guard): Fixed in pi-coding-agent 0.65.0
 * - Patch 4 (Google schema const->enum): Fixed in pi-ai 0.65.0
 *
 * This file is kept as infrastructure for future patches if needed.
 */

import { readFileSync, writeFileSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '..');

let patchCount = 0;
let skipCount = 0;

function patchFile(relPath, patches) {
  const absPath = resolve(projectRoot, relPath);

  if (!existsSync(absPath)) {
    console.log(`  SKIP ${relPath} (file not found)`);
    skipCount++;
    return;
  }

  let content = readFileSync(absPath, 'utf-8');
  let filePatched = false;

  for (const { from, to, description } of patches) {
    if (content.includes(to)) {
      console.log(`  OK   ${relPath} -- already patched (${description})`);
      continue;
    }
    if (!content.includes(from)) {
      console.log(`  WARN ${relPath} -- pattern not found, may need update (${description})`);
      skipCount++;
      continue;
    }
    content = content.replace(from, to);
    filePatched = true;
    patchCount++;
    console.log(`  FIX  ${relPath} -- ${description}`);
  }

  if (filePatched) {
    writeFileSync(absPath, content, 'utf-8');
  }
}

console.log('[patch-deps] Checking postinstall patches for @mariozechner/pi-ai...');

// No patches needed as of pi-coding-agent@0.65.0 / pi-ai@0.65.0
// Add future patches below using patchFile() if needed.

console.log(`[patch-deps] Done. ${patchCount} patch(es) applied, ${skipCount} skipped.`);
