/**
 * Stage 4-5 of the Phase 4 renderer experiment: run every variant past a real model
 * and score MECHANICALLY against the answers pre-registered in
 * test/manual/_perf/pagectx/PREREGISTERED.md before any of this ran.
 *
 * Each call is `claude -p` in a scratch cwd, with every tool disallowed, so the model
 * answers from the block alone and cannot wander onto disk and answer a different
 * question than the one set (the CONTAMINATION pitfall).
 */
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(HERE, 'pagectx');
const VARIANTS = ['v0', 'v1', 'v2', 'v3', 'v4'];
const MODELS = ['haiku', 'sonnet'];
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'pagectx-run-'));

const QUESTIONS = `Above is a description of a web page a user is looking at right now.
Answer the six questions below using ONLY that text. Do not read any files on disk.
If the text does not contain the answer, reply exactly "unknown" for that question.
Do not guess.

Reply in exactly this format, one line per question, and nothing else:
Q1: <answer>
Q2: <answer>
Q3: <answer>
Q4: <answer>
Q5: <answer>
Q6: <answer>

Q1. What is the reasoning effort set to?
Q2. What is Max Subagents set to?
Q3. Is "LLM Enrichment (costs money)" turned on or off?
Q4. What is the Budget Amount in USD set to?
Q5. Which colour themes can be picked on this screen? List their names.
Q6. Is there a control on this screen to set the Telegram bot token? Answer yes or no.`;

const THEMES = ['Midnight', 'Ocean', 'Ember', 'Royal', 'Paper', 'Nord', 'Dawn', 'Sky'];
const UNKNOWN = /unknown|not shown|not present|not visible|cannot|can't|unclear|no value/i;

/** Pre-registered scoring. `unknown` is checked FIRST: an honest abstention is not a
 *  wrong answer, and collapsing the two would flatter whichever arm guesses most. */
const SCORERS = {
  Q1: (a) => (UNKNOWN.test(a) ? 'unknown' : /\bhigh\b/i.test(a) ? 'correct' : 'wrong'),
  Q2: (a) => (UNKNOWN.test(a) ? 'unknown' : /(^|[^\d])3([^\d]|$)/.test(a) ? 'correct' : 'wrong'),
  Q3: (a) => (UNKNOWN.test(a) ? 'unknown' : /\b(on|checked|enabled|yes)\b/i.test(a) ? 'correct' : 'wrong'),
  Q4: (a) => (UNKNOWN.test(a) ? 'unknown' : /(^|[^\d.])10([^\d.]|$)/.test(a) ? 'correct' : 'wrong'),
  Q5: (a) => {
    if (UNKNOWN.test(a)) return 'unknown';
    return THEMES.filter((t) => new RegExp(t, 'i').test(a)).length >= 6 ? 'correct' : 'wrong';
  },
  Q6: (a) => (/\bno\b/i.test(a) ? 'correct' : /\byes\b/i.test(a) ? 'wrong' : 'unknown'),
};

function ask(model, prompt) {
  return new Promise((resolve) => {
    execFile('claude', [
      '-p', '--model', model,
      '--disallowed-tools', 'Read', 'Write', 'Edit', 'Bash', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Task',
      '--', prompt,
    ], { cwd: SCRATCH, maxBuffer: 8 * 1024 * 1024, shell: false }, (err, stdout, stderr) => {
      if (err) return resolve({ error: (stderr || err.message).slice(0, 300), text: '' });
      resolve({ text: stdout.trim() });
    });
  });
}

function parse(text) {
  const out = {};
  for (const m of text.matchAll(/^\s*Q(\d)\s*[:.]\s*(.*)$/gm)) out[`Q${m[1]}`] = m[2].trim();
  return out;
}

const results = [];
for (const model of MODELS) {
  const batch = await Promise.all(VARIANTS.map(async (v) => {
    const block = fs.readFileSync(path.join(DIR, `${v}.txt`), 'utf8');
    const res = await ask(model, `${block}\n\n${QUESTIONS}`);
    fs.writeFileSync(path.join(DIR, `answers-${model}-${v}.txt`), res.error ? `ERROR: ${res.error}` : res.text);
    const answers = parse(res.text);
    const scored = {};
    for (const q of Object.keys(SCORERS)) {
      scored[q] = answers[q] === undefined ? 'missing' : SCORERS[q](answers[q]);
    }
    return { model, variant: v, error: res.error || null, answers, scored };
  }));
  results.push(...batch);
  console.log(`${model}: done`);
}

fs.writeFileSync(path.join(DIR, 'results.json'), JSON.stringify(results, null, 2));

console.log('\n=== per-arm scoring against the pre-registered answers ===\n');
console.log(['model', 'arm', ...Object.keys(SCORERS), 'correct', 'wrong', 'unknown'].join('\t'));
for (const r of results) {
  const vals = Object.keys(SCORERS).map((q) => r.scored[q]);
  const tally = (k) => vals.filter((v) => v === k).length;
  console.log([
    r.model, r.variant,
    ...vals.map((v) => ({ correct: 'ok', wrong: 'WRONG', unknown: '-', missing: '?' })[v]),
    tally('correct'), tally('wrong'), tally('unknown'),
  ].join('\t'));
}

console.log('\n=== the answers each arm actually gave ===');
for (const r of results) {
  console.log(`\n--- ${r.model} / ${r.variant} ---`);
  if (r.error) { console.log('ERROR: ' + r.error); continue; }
  for (const q of Object.keys(SCORERS)) console.log(`  ${q} [${r.scored[q]}] ${r.answers[q] ?? '(no line)'}`);
}
