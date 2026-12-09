/**
 * THE SAFETY GATE for editing markdown as prose.
 *
 * Run over EVERY real markdown file this app owns -- tasks the supervisor
 * parses, agent personas, workflow briefs and PRDs, memory -- and prove that
 * loading one into the prose editor and writing it back gives byte-identical
 * bytes, or that the editor declines it and leaves the user in the source
 * editor. Nothing in between: a file that neither survives nor is declined is
 * a file this feature would quietly rewrite.
 *
 * READ-ONLY. It never writes, and never touches a file it did not read.
 *
 * Usage:  npx tsx test/manual/markdown-roundtrip-corpus-gate.ts [--verbose]
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  toEditorDoc, fromEditorDoc, roundTrips, detectLineEnding,
} from '../../scripts/dashboard/client/src/lib/markdown-source.js';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA_ROOT = process.env.EXSECAI_DATA_DIR || CODE_ROOT;
const VERBOSE = process.argv.includes('--verbose');

const SKIP = /node_modules|\.git$|\.worktrees|_output|dist$/;

function walk(dir: string, out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP.test(e.name)) walk(full, out);
    } else if (e.name.endsWith('.md')) {
      out.push(full);
    }
  }
  return out;
}

// The directories whose markdown is machine-read. A rewrite here is not a
// cosmetic diff -- it is a task file the supervisor has to keep parsing.
const ROOTS = ['TASKS', 'AGENTS', 'WORKFLOWS', 'MEMORY', 'TASKS-EXAMPLES', 'RALPH']
  .flatMap(name => [path.join(DATA_ROOT, name), path.join(CODE_ROOT, name)])
  .filter((dir, i, all) => all.indexOf(dir) === i && fs.existsSync(dir));

const files = [...new Set(ROOTS.flatMap(r => walk(r)))];

let survives = 0;
let declined = 0;
const broken: Array<{ file: string; why: string }> = [];
const endings: Record<string, number> = {};

for (const file of files) {
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }

  const ending = detectLineEnding(text);
  endings[ending] = (endings[ending] || 0) + 1;

  if (!roundTrips(text)) {
    declined++;
    if (VERBOSE) console.log(`  declined (${ending}): ${path.relative(DATA_ROOT, file)}`);
    continue;
  }

  const { doc, lineEnding } = toEditorDoc(text);
  const back = fromEditorDoc(doc, lineEnding);
  if (back === text) {
    survives++;
  } else {
    const at = [...text].findIndex((c, i) => c !== back[i]);
    broken.push({
      file: path.relative(DATA_ROOT, file),
      why: `differs at offset ${at}: ${JSON.stringify(text.slice(at, at + 20))}`
        + ` vs ${JSON.stringify(back.slice(at, at + 20))}`,
    });
  }
}

console.log(`\nmarkdown files examined: ${files.length}`);
console.log(`  line endings: ${JSON.stringify(endings)}`);
console.log(`  byte-identical round trip: ${survives}`);
console.log(`  declined (prose mode refuses, source editor used): ${declined}`);
console.log(`  SILENTLY REWRITTEN: ${broken.length}`);

for (const b of broken.slice(0, 20)) console.log(`    ${b.file}\n      ${b.why}`);

// The gate must have something to say. An empty corpus would "pass" while
// proving nothing at all.
if (files.length < 100) {
  console.error(`\nFAIL: only ${files.length} files found -- the corpus is not where this expected it.`);
  process.exit(2);
}

if (broken.length > 0) {
  console.error('\nFAIL: prose mode would rewrite the files listed above.');
  process.exit(1);
}

console.log('\nPASS: every file either survives byte-identical or is declined.');
