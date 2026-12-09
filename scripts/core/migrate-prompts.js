/**
 * Migration script: prompt-library.json -> .md task files in TASKS/GENERAL/
 *
 * Usage: node scripts/core/migrate-prompts.js
 *
 * For each prompt in CONFIG/prompt-library.json:
 *   1. Generates a filename: prompt-{slug}.md
 *   2. Builds frontmatter from JSON fields
 *   3. Title becomes # heading, text becomes body
 *   4. If prompt-{id}-scheduled.md exists, merges Status/Last Run, deletes old file
 *   5. Renames prompt-library.json to prompt-library.json.bak
 */

import fs from 'fs';
import path from 'path';
import { parseTaskField, slugify, buildPromptContent } from './parse-task.js';
import { atomicWrite } from './file-ops.js';

const PROJECT_ROOT = process.cwd();
const CONFIG_DIR = path.join(PROJECT_ROOT, 'CONFIG');
const TASKS_DIR = path.join(PROJECT_ROOT, 'TASKS');
const GENERAL_DIR = path.join(TASKS_DIR, 'GENERAL');

function migrate() {
  const jsonPath = path.join(CONFIG_DIR, 'prompt-library.json');

  if (!fs.existsSync(jsonPath)) {
    console.log('[migrate-prompts] No prompt-library.json found. Nothing to migrate.');
    return;
  }

  let prompts;
  try {
    prompts = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  } catch (err) {
    console.error('[migrate-prompts] Failed to parse prompt-library.json:', err.message);
    process.exit(1);
  }

  if (!Array.isArray(prompts) || prompts.length === 0) {
    console.log('[migrate-prompts] prompt-library.json is empty. Nothing to migrate.');
    return;
  }

  // Ensure GENERAL directory exists
  if (!fs.existsSync(GENERAL_DIR)) {
    fs.mkdirSync(GENERAL_DIR, { recursive: true });
  }

  const usedFilenames = new Set();
  let migrated = 0;
  let scheduledMerged = 0;

  for (const prompt of prompts) {
    // Generate unique filename
    let base = `prompt-${slugify(prompt.title || prompt.id)}`;
    let filename = `${base}.md`;
    let counter = 2;
    while (usedFilenames.has(filename) || fs.existsSync(path.join(GENERAL_DIR, filename))) {
      filename = `${base}-${counter}.md`;
      counter++;
    }
    usedFilenames.add(filename);

    // Check for existing scheduled task file to merge status/lastRun
    let status = 'Pending';
    let lastRun = null;
    const scheduledFile = path.join(GENERAL_DIR, `prompt-${prompt.id}-scheduled.md`);
    const hadScheduledFile = fs.existsSync(scheduledFile);
    if (hadScheduledFile) {
      const scheduledContent = fs.readFileSync(scheduledFile, 'utf8');
      status = parseTaskField(scheduledContent, 'Status') || 'Pending';
      lastRun = parseTaskField(scheduledContent, 'Last Run') || null;
      scheduledMerged++;
    }

    // Build and write the new .md file
    const mdContent = buildPromptContent(
      {
        id: prompt.id,
        status,
        folder: prompt.folder,
        tags: prompt.tags,
        schedule: prompt.schedule,
        lastRun,
        lastUsedAt: prompt.lastUsedAt,
      },
      prompt.title,
      prompt.text,
    );
    atomicWrite(path.join(GENERAL_DIR, filename), mdContent);
    console.log(`[migrate-prompts] Created: ${filename}${hadScheduledFile ? ' (merged from scheduled task)' : ''}`);

    // Delete old scheduled task file
    if (hadScheduledFile) {
      try {
        fs.unlinkSync(scheduledFile);
        console.log(`[migrate-prompts] Deleted old scheduled file: prompt-${prompt.id}-scheduled.md`);
      } catch (err) {
        console.warn(`[migrate-prompts] Could not delete ${scheduledFile}: ${err.message}`);
      }
    }

    migrated++;
  }

  // Rename JSON to .bak
  const bakPath = jsonPath + '.bak';
  fs.renameSync(jsonPath, bakPath);
  console.log(`[migrate-prompts] Renamed prompt-library.json -> prompt-library.json.bak`);

  console.log(`[migrate-prompts] Migration complete: ${migrated} prompts migrated, ${scheduledMerged} scheduled tasks merged.`);
}

migrate();
