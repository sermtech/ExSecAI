/**
 * P6 BASELINE CAPTURE -- run ONCE, against the code as it stood before P6.
 *
 * Writes test/fixtures/p6-baseline.json, which is the reference the
 * byte-identity tests assert against. It captures two things from the REAL
 * pre-P6 sources (read out of `git show HEAD:...`, never re-typed by hand, so
 * the fixture cannot silently agree with a formula I just rewrote):
 *
 *   reflectionPrompts -- the three reflection prompt generators' output
 *   systemPromptExtra -- supervisor.js's appendSystemPromptOverride result
 *
 * Regenerate only to re-baseline deliberately:
 *   node test/fixtures/p6-capture-baseline.mjs <git-ref>
 */
import fs from 'fs';
import path from 'path';

import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const ref = process.argv[2] || 'HEAD';
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');

function show(relPath) {
  return execFileSync('git', ['show', `${ref}:${relPath}`], { cwd: repo, encoding: 'utf8' });
}

// --- 1. reflection prompts, from the pre-P6 self-evolution.js ---------------
// Loaded as a real module from a temp copy so the generators run exactly as
// they did, including buildInsightBlock, which is not exported.
// It is written BESIDE the real module (and removed immediately) so its own
// relative imports resolve against the real tree.
const sePath = path.join(repo, 'scripts', 'supervisor', `__p6_baseline_${Date.now()}.js`);
fs.writeFileSync(sePath, show('scripts/supervisor/self-evolution.js'));
let se;
try {
  se = await import('file:///' + sePath.replace(/\\/g, '/'));
} finally {
  fs.unlinkSync(sePath);
}

// The prompts embed today's date and a clock-derived insight id; both are
// normalised out so the fixture stays comparable tomorrow.
const scrub = (s) => s
  .replace(/ins_\d+/g, 'ins_FIXED')
  .replace(/\d{4}-\d{2}-\d{2}/g, 'DATE');

const reflectionPrompts = {
  task: scrub(se.generateReflectionPrompt('my-task', 'Completed', '42.5', '$0.03')),
  taskWithUserLearning: scrub(
    se.generateReflectionPrompt('my-task', 'Completed', '42.5', '$0.03', { includeUserLearning: true })
  ),
  chat: scrub(se.generateChatReflectionPrompt(5, '120.0')),
  liveAssist: scrub(se.generateLiveAssistReflectionPrompt(10, '300.0')),
};

// --- 2. the assembled system-prompt extra block, from pre-P6 supervisor.js --
// Lifted verbatim out of the source rather than restated here.
const supervisorSrc = show('scripts/supervisor.js');
const start = supervisorSrc.indexOf('appendSystemPromptOverride: (base) => {');
if (start === -1) throw new Error('appendSystemPromptOverride not found in ' + ref);
const open = supervisorSrc.indexOf('{', start);
let depth = 0;
let end = -1;
for (let i = open; i < supervisorSrc.length; i++) {
  if (supervisorSrc[i] === '{') depth++;
  else if (supervisorSrc[i] === '}') {
    depth--;
    if (depth === 0) { end = i; break; }
  }
}
if (end === -1) throw new Error('unbalanced braces in appendSystemPromptOverride');
const bodySrc = supervisorSrc.slice(open + 1, end);

const buildOld = new Function(
  'base', 'bootstrapContext', 'agentSection', 'skillsSection', 'fastBlockOrEmpty', 'getAdvancedSetting',
  bodySrc
);
const fastBlockOrEmpty = (await import('../../scripts/core/fast-mode.js')).fastBlockOrEmpty;

const cases = {
  // THE CRITICAL ONE: no agent, no bootstrap, no skills -- an ordinary task.
  bare: { bootstrapContext: '', agentSection: '', skillsSection: '' },
  bootstrapOnly: { bootstrapContext: 'BOOT', agentSection: '', skillsSection: '' },
  agentOnly: { bootstrapContext: '', agentSection: '\nAgent Role:\nROLE', skillsSection: '' },
  all: { bootstrapContext: 'BOOT', agentSection: '\nAgent Role:\nROLE', skillsSection: '\nSkills Reference:\nSKILLS' },
};

const systemPromptExtra = {};
for (const [name, c] of Object.entries(cases)) {
  for (const fast of [false, true]) {
    const out = buildOld(
      ['BASE'], c.bootstrapContext, c.agentSection, c.skillsSection,
      fastBlockOrEmpty, (key, def) => (key === 'fast_mode_enabled' ? fast : def)
    );
    systemPromptExtra[`${name}${fast ? '+fast' : ''}`] = out;
  }
}

const out = { capturedFrom: execFileSync('git', ['rev-parse', ref], { cwd: repo, encoding: 'utf8' }).trim(), reflectionPrompts, systemPromptExtra };
fs.writeFileSync(path.join(here, 'p6-baseline.json'), JSON.stringify(out, null, 2) + '\n');
console.log('wrote p6-baseline.json from', out.capturedFrom);
