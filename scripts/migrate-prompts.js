#!/usr/bin/env node
// One-time migration: move all Type:prompt files from TASKS/* into TASKS/PROMPTS/
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TASKS_DIR = path.join(ROOT, 'TASKS');
const PROMPTS_DIR = path.join(TASKS_DIR, 'PROMPTS');

function hasTypePrompt(content) {
  return /^Type:\s*prompt\s*$/mi.test(content);
}

function scanDir(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === 'PROMPTS') continue; // skip destination
      const sub = path.join(dir, entry.name);
      results.push(...scanDir(sub));
    } else if (entry.name.endsWith('.md') && !entry.name.endsWith('.archived')) {
      results.push(path.join(dir, entry.name));
    }
  }
  return results;
}

function migrate() {
  if (!fs.existsSync(PROMPTS_DIR)) {
    fs.mkdirSync(PROMPTS_DIR, { recursive: true });
    console.log('Created TASKS/PROMPTS/');
  }

  const allFiles = scanDir(TASKS_DIR);
  let moved = 0;

  for (const filePath of allFiles) {
    let content;
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }

    if (!hasTypePrompt(content)) continue;

    const fileName = path.basename(filePath);
    let dest = path.join(PROMPTS_DIR, fileName);

    // Avoid overwriting if a file with the same name already exists
    if (fs.existsSync(dest)) {
      const ext = path.extname(fileName);
      const base = path.basename(fileName, ext);
      let counter = 2;
      while (fs.existsSync(dest)) {
        dest = path.join(PROMPTS_DIR, `${base}-${counter}${ext}`);
        counter++;
      }
    }

    fs.renameSync(filePath, dest);
    console.log(`Moved: ${path.relative(ROOT, filePath)} -> TASKS/PROMPTS/${path.basename(dest)}`);
    moved++;
  }

  if (moved === 0) {
    console.log('No Type:prompt files found outside TASKS/PROMPTS/ -- nothing to migrate.');
  } else {
    console.log(`\nDone. Moved ${moved} prompt file(s).`);
  }
}

migrate();
