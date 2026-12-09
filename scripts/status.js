import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { resolveDataRoot } from './core/data-root.js';
import { exitOnHelp } from './core/cli-help.js';

exitOnHelp('usage: node scripts/status.js   (lists the tasks in <DATA_ROOT>/TASKS)');

// scripts/ -> repo root (CODE_ROOT)
const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// DATA_ROOT, not process.cwd(): tasks live in the data root, and running this
// from the repo listed the repo's stale TASKS/ instead of the real ones.
const TASKS_DIR = path.join(resolveDataRoot({ codeRoot: CODE_ROOT }), 'TASKS');

if (!fs.existsSync(TASKS_DIR)) {
    console.log('No TASKS/ directory found.');
    process.exit(0);
}

const tasks = fs.readdirSync(TASKS_DIR).filter(f => f.endsWith('.md'));

if (tasks.length === 0) {
    console.log('No tasks found.');
    process.exit(0);
}

console.log('Priority  Status       Schedule          Name');
console.log('--------  -----------  ----------------  ----');

tasks.forEach(file => {
    const content = fs.readFileSync(path.join(TASKS_DIR, file), 'utf8');
    const status = (content.match(/^Status:\s*(.+)$/mi) || [, 'Unknown'])[1].trim();
    const priority = (content.match(/^Priority:\s*(.+)$/mi) || [, '-'])[1].trim();
    const schedule = (content.match(/^Schedule:\s*(.+)$/mi) || [, '-'])[1].trim();
    console.log(`${priority.padEnd(10)}${status.padEnd(13)}${schedule.padEnd(18)}${file}`);
});
