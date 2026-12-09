/**
 * Phase 6 (docs/plans/2026-09-28-visual-automation-builder-phase6-spec.md): the
 * agent co-builder's loop and prompt, with a SCRIPTED fake model.
 *
 * The seam is the `ask` argument of `draftAutomation` -- one model turn. The real
 * load check (a child process, `check-automation-bodies.js --graph=`) runs in
 * every test, because a fake checker would prove the loop and nothing about what
 * the canvas's Save refuses. NOTHING HERE CALLS A REAL MODEL. Data roots are
 * throwaway; never the live one.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';

import { EXAMPLE_TEMPLATES, buildDraftPrompt, draftAutomation, writeDraft } from '../scripts/supervisor/automation-draft.js';
import { CODE_ROOT, NOTIFY_GRAPH, seedSplit, tempRoot } from './helpers/automation-api.js';

const BLANK = (id) => ({ id, label: 'Blank', uses: [], nodes: [{ id: 'wake', kind: 'trigger' }], edges: [] });

/** A parse-valid graph the LOADER refuses: an unknown node type. */
const UNKNOWN_TYPE = (id) => ({
  id, label: 'Bad', uses: [],
  nodes: [{ id: 'wake', kind: 'trigger' }, { id: 'x', kind: 'step', type: 'teleport', config: {} }],
  edges: [{ from: 'wake', to: 'x' }],
});

/** The answer format: the graph plus a suggested start. */
const A = (graph, when) => (when === undefined ? { graph } : { graph, when });

/** A scripted model: answers in order (the last repeats), recording every prompt. */
function fakeModel(answers, costPerTurn = 0.001) {
  const prompts = [];
  return {
    prompts,
    ask: async (prompt) => {
      const a = answers[Math.min(prompts.length, answers.length - 1)];
      prompts.push(prompt);
      return { text: typeof a === 'string' ? a : JSON.stringify(a), costUsd: costPerTurn };
    },
  };
}

function setup(t, name = 'demo') {
  const root = tempRoot(t);
  const dir = seedSplit(root, name, BLANK(name));
  return { root, name, dir, graphFile: path.join(dir, 'graph.json') };
}

const draft = (s, model, description = 'notify me that it works') => draftAutomation({
  dataRoot: s.root, codeRoot: CODE_ROOT, name: s.name, description, ask: model.ask,
});

function seedFiles(s) {
  fs.mkdirSync(path.join(s.dir, 'rules'), { recursive: true });
  fs.mkdirSync(path.join(s.dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(s.dir, 'rules', 'important.md'), 'urgent = important\n');
  fs.writeFileSync(path.join(s.dir, 'data', 'people.csv'), 'name\n');
}

test('a valid answer on the first try: one turn, valid, cost summed, nothing written', async (t) => {
  const s = setup(t);
  const before = fs.readFileSync(s.graphFile, 'utf8');
  const model = fakeModel([A(NOTIFY_GRAPH('demo'))]);
  const out = await draft(s, model);
  assert.equal(out.valid, true);
  assert.deepEqual(out.problems, []);
  assert.equal(out.turns, 1);
  assert.equal(out.costUsd, 0.001);
  assert.deepEqual(out.document.nodes.map((n) => n.id), ['wake', 'tell']);
  assert.equal(fs.readFileSync(s.graphFile, 'utf8'), before, 'drafting never writes');
});

test('not-JSON then a fenced valid answer costs one quoted retry', async (t) => {
  const s = setup(t);
  const model = fakeModel(['Sure! I would build a notifier.', `Here:\n\`\`\`json\n${JSON.stringify(A(NOTIFY_GRAPH('demo')))}\n\`\`\``], 0.002);
  const out = await draft(s, model);
  assert.equal(out.valid, true);
  assert.equal(out.turns, 2);
  assert.equal(out.costUsd, 0.004, 'both turns are counted');
  assert.match(model.prompts[1], /Your previous answer was rejected/);
  assert.match(model.prompts[1], /Sure! I would build a notifier/, 'the rejected answer is quoted');
  assert.match(model.prompts[1], /contains no JSON/, 'and so is the reason');
});

test('JSON that is not a graph (schema failure) is retried once with the problems quoted', async (t) => {
  const s = setup(t);
  const model = fakeModel([{ id: 'demo', label: 'x', nodes: [], edges: [{ from: 'a', to: 'b' }] }, A(NOTIFY_GRAPH('demo'))]);
  const out = await draft(s, model);
  assert.equal(out.valid, true);
  assert.equal(out.turns, 2);
  assert.match(model.prompts[1], /Your previous answer was rejected:\n- /);
});

test('valid JSON that fails the LOAD CHECK is repaired once, quoting the check problem', async (t) => {
  const s = setup(t);
  const model = fakeModel([A(UNKNOWN_TYPE('demo')), A(NOTIFY_GRAPH('demo'))]);
  const out = await draft(s, model);
  assert.equal(out.valid, true, JSON.stringify(out.problems));
  assert.equal(out.turns, 2);
  assert.match(model.prompts[1], /teleport/, 'the repair turn quotes the load problem');
  assert.match(model.prompts[1], /"type": "teleport"/, 'and the rejected graph');
  assert.deepEqual(out.document.nodes.map((n) => n.id), ['wake', 'tell'], 'the repaired graph is returned');
});

test('failing the load check twice returns the problems and the best draft, valid false, nothing written', async (t) => {
  const s = setup(t);
  const before = fs.readFileSync(s.graphFile, 'utf8');
  const model = fakeModel([A(UNKNOWN_TYPE('demo'))]);
  const out = await draft(s, model);
  assert.equal(out.valid, false);
  assert.equal(out.turns, 2, 'one repair turn, not more');
  assert.ok(out.problems.length > 0 && out.problems.every((p) => p.kind === 'load' && /teleport/.test(p.message)), JSON.stringify(out.problems));
  assert.ok(out.document, 'the best draft comes back for the owner to fix on the canvas');
  assert.equal(fs.readFileSync(s.graphFile, 'utf8'), before);
});

test('unusable twice in a row: graph null, valid false, two turns', async (t) => {
  const s = setup(t);
  const out = await draft(s, fakeModel(['no json here', 'still none']));
  assert.equal(out.valid, false);
  assert.equal(out.document, null);
  assert.equal(out.turns, 2);
  assert.equal(out.problems[0].kind, 'json');
});

test('an unusable REPAIR keeps the earlier draft and its load problems, and says why the repair was dropped', async (t) => {
  const s = setup(t);
  const out = await draft(s, fakeModel([A(UNKNOWN_TYPE('demo')), 'oops']));
  assert.equal(out.valid, false);
  assert.ok(out.document);
  assert.ok(out.problems.some((p) => p.kind === 'load'));
  assert.ok(out.problems.some((p) => /repair turn was unusable/.test(p.message)));
});

test('writeDraft refuses a draft with problems, and saves a valid one like a canvas save does', async (t) => {
  const s = setup(t);
  const before = fs.readFileSync(s.graphFile, 'utf8');
  const bad = await draft(s, fakeModel([A(UNKNOWN_TYPE('demo'))]));
  assert.throws(() => writeDraft({ dataRoot: s.root, name: s.name, draft: bad }), /NOT written/);
  assert.equal(fs.readFileSync(s.graphFile, 'utf8'), before);
  assert.throws(() => writeDraft({ dataRoot: s.root, name: s.name, draft: { document: null, problems: [], valid: true } }), /NOT written/);

  const good = await draft(s, fakeModel([A(NOTIFY_GRAPH('demo'))]));
  writeDraft({ dataRoot: s.root, name: s.name, draft: good });
  const onDisk = JSON.parse(fs.readFileSync(s.graphFile, 'utf8'));
  assert.deepEqual(onDisk.nodes.map((n) => n.id), ['wake', 'tell']);
  assert.ok(fs.readFileSync(s.graphFile, 'utf8').endsWith('}\n'));
});

test('the prompt carries the catalog, the schema and BOTH examples, read from the files', (t) => {
  const s = setup(t);
  seedFiles(s);
  const prompt = buildDraftPrompt({ codeRoot: CODE_ROOT, dataRoot: s.root, name: s.name, description: 'do a thing' });
  const catalog = JSON.parse(fs.readFileSync(path.join(CODE_ROOT, 'scripts/automation/schema/node-catalog.json'), 'utf8'));
  assert.ok(prompt.includes(JSON.stringify(catalog)), 'the whole catalog, compact');
  for (const type of catalog.types) assert.ok(prompt.includes(`"type":"${type.type}"`), `type ${type.type}`);
  for (const fn of catalog.library) assert.ok(prompt.includes(fn.name), `library ${fn.name}`);
  assert.ok(prompt.includes('$defs'), 'the graph schema');
  assert.deepEqual([...EXAMPLE_TEMPLATES], ['inbox-triage', 'meeting-prep']);
  for (const ex of EXAMPLE_TEMPLATES) {
    const file = fs.readFileSync(path.join(CODE_ROOT, 'scripts/automation/src/automations', ex, 'graph.json'), 'utf8').trim();
    assert.ok(prompt.includes(`--- example: ${ex} ---`));
    assert.ok(prompt.includes(file), `${ex}: the whole shipped file is in the prompt`);
  }
  assert.ok(prompt.includes('- rules/important.md') && prompt.includes('- data/people.csv'), 'the automation\'s own file list');
  assert.ok(prompt.includes('do a thing'));
});

test('the prompt states the draft-only, placeholder and never-invent rules', (t) => {
  const s = setup(t);
  const prompt = buildDraftPrompt({ codeRoot: CODE_ROOT, dataRoot: s.root, name: s.name, description: 'reply to my mail' });
  assert.match(prompt, /Never use a Gmail send \(google command gmail-send\) unless the owner's description explicitly asks to send/);
  assert.match(prompt, /gmail-draft/);
  assert.match(prompt, /beginning with CHANGE-ME-/);
  assert.match(prompt, /"guard"/);
  assert.match(prompt, /NEVER INVENT IDS/);
  assert.match(prompt, /READ-ONLY/);
  assert.match(prompt, /secret/);
});

test('the prompt tells an email-trigger payload from a plain schedule (live draft 2026-09-28 read trigger.messages on a schedule)', (t) => {
  const s = setup(t);
  const prompt = buildDraftPrompt({ codeRoot: CODE_ROOT, dataRoot: s.root, name: s.name, description: 'check my Gmail every 5 minutes' });
  assert.match(prompt, /EMAIL trigger/);
  assert.match(prompt, /Trigger Poll/);
  assert.match(prompt, /must never reference \{\{ trigger\.messages \}\}/);
});

test('a description that never asks to send: the drafter is told so, and a draft-only graph loads with no gmail-send', async (t) => {
  const s = setup(t);
  const draftOnly = {
    id: 'demo', label: 'Reply drafts', uses: [],
    nodes: [
      { id: 'wake', kind: 'trigger', label: 'Every 5 minutes' },
      { id: 'mail', kind: 'step', type: 'google', config: { command: 'gmail-search', args: { query: 'is:unread' } } },
      { id: 'tell', kind: 'step', type: 'notify', config: { text: 'drafted', key: 'k' } },
    ],
    edges: [{ from: 'wake', to: 'mail' }, { from: 'mail', to: 'tell' }],
  };
  const model = fakeModel([A(draftOnly)]);
  const out = await draft(s, model, 'every 5 minutes check my Gmail and tell me on Telegram');
  assert.equal(out.valid, true, JSON.stringify(out.problems));
  assert.match(model.prompts[0], /unless the owner's description explicitly asks to send/);
  assert.ok(!JSON.stringify(out.document).includes('gmail-send'));
});

test('refusals before any model is asked: empty description, missing automation', async (t) => {
  const s = setup(t);
  const model = fakeModel([A(NOTIFY_GRAPH('demo'))]);
  await assert.rejects(() => draft(s, model, '   '), /description is required/);
  await assert.rejects(() => draftAutomation({ dataRoot: s.root, codeRoot: CODE_ROOT, name: 'ghost', description: 'x', ask: model.ask }), /does not exist/);
  assert.equal(model.prompts.length, 0, 'no model call was spent');
});

// ---- 2026-09-29 journey fixes: item 8 (effectiveUses + when) and item 17 (short trigger label) ----

import { effectiveUses } from '../scripts/supervisor/automation-module.js';
import { DEFAULT_LLM_BACKEND } from '../scripts/supervisor/automation-llm.js';
import { parseGraphFile } from '../scripts/automation/src/graph/graph-file.ts';
import { validateWhen } from '../scripts/supervisor/automation-draft.js';

test('the draft carries effectiveUses, computed by the loader\'s own function (declared + derived)', async (t) => {
  const s = setup(t);
  const out = await draft(s, fakeModel([A(NOTIFY_GRAPH('demo'))]));
  const expected = [...effectiveUses(parseGraphFile(NOTIFY_GRAPH('demo'), 'x'), DEFAULT_LLM_BACKEND)];
  assert.ok(expected.length > 0, 'the fixture derives at least one action (a notify node), so this is not vacuous');
  assert.deepEqual(out.effectiveUses, expected);
  assert.ok(out.effectiveUses.includes('notify'));
});

test('effectiveUses is null (not a guess) when no graph came back', async (t) => {
  const s = setup(t);
  const out = await draft(s, fakeModel(['no json here', 'still none']));
  assert.equal(out.document, null);
  assert.equal(out.effectiveUses, null);
  assert.equal(out.when, null);
});

test('a valid schedule suggestion comes back as when; a valid email one too; manual is kept', async (t) => {
  const s = setup(t);
  const sched = await draft(s, fakeModel([A(NOTIFY_GRAPH('demo'), { kind: 'schedule', schedule: 'weekly on friday at 6:00 PM' })]));
  assert.deepEqual(sched.when, { kind: 'schedule', schedule: 'weekly on friday at 6:00 PM' });
  assert.equal(sched.whenProblem, null);
  const mail = await draft(s, fakeModel([A(NOTIFY_GRAPH('demo'), { kind: 'email', poll: '5m', match: 'is:unread' })]));
  assert.deepEqual(mail.when, { kind: 'email', poll: '5m', match: 'is:unread' });
  const manual = await draft(s, fakeModel([A(NOTIFY_GRAPH('demo'), { kind: 'manual' })]));
  assert.deepEqual(manual.when, { kind: 'manual' });
});

test('an invalid when is DROPPED with a problem noted, and the graph stays valid (never guessed)', async (t) => {
  const s = setup(t);
  for (const bad of [
    { kind: 'schedule', schedule: 'whenever I feel like it' },
    { kind: 'schedule' },
    { kind: 'email', poll: 'often', match: 'is:unread' },
    { kind: 'email', poll: '5m', match: '' },
    { kind: 'email', poll: '2h', match: 'is:unread' },
    { kind: 'webhook', token: 'x' },
    'daily',
  ]) {
    const out = await draft(s, fakeModel([A(NOTIFY_GRAPH('demo'), bad)]));
    assert.equal(out.when, null, JSON.stringify(bad));
    assert.match(out.whenProblem, /trigger suggestion/, JSON.stringify(bad));
    assert.equal(out.valid, true, 'a bad suggestion does not make the graph invalid');
    assert.deepEqual(out.problems, []);
  }
});

test('validateWhen: fields are checked by the scheduler and trigger parsers, extra keys are dropped', () => {
  assert.deepEqual(validateWhen({ kind: 'schedule', schedule: 'every 2 hours', extra: 1 }), { when: { kind: 'schedule', schedule: 'every 2 hours' }, problem: null });
  assert.deepEqual(validateWhen({ kind: 'email', poll: '30s', match: 'CHANGE-ME' }).when, { kind: 'email', poll: '30s', match: 'CHANGE-ME' });
  assert.equal(validateWhen({ kind: 'email', poll: '5m', match: 'a\nb' }).when, null, 'multi-line match would corrupt the task file');
  assert.equal(validateWhen(undefined).when, null);
  assert.equal(validateWhen(undefined).problem, null, 'no suggestion given is not a problem');
});

test('a BARE graph (no {graph, when} wrapper) is refused with a quoted retry, then accepted wrapped', async (t) => {
  const s = setup(t);
  const model = fakeModel([NOTIFY_GRAPH('demo'), A(NOTIFY_GRAPH('demo'))]);
  const out = await draft(s, model);
  assert.equal(out.turns, 2);
  assert.match(model.prompts[1], /wrap|"graph"/);
  assert.equal(out.valid, true);
});

test('the prompt asks for the {graph, when} answer format and lists the when shapes', (t) => {
  const s = setup(t);
  const prompt = buildDraftPrompt({ codeRoot: CODE_ROOT, dataRoot: s.root, name: s.name, description: 'x' });
  assert.match(prompt, /"graph"/);
  assert.match(prompt, /"kind":"schedule"/);
  assert.match(prompt, /"kind":"email"/);
  assert.match(prompt, /"kind":"manual"/);
  assert.doesNotMatch(prompt, /OUTPUT: ONLY the graph\.json document/, 'the old bare format is gone');
});

test('the prompt asks for a SHORT trigger label and puts longer explanation in a note node (item 17)', (t) => {
  const s = setup(t);
  const prompt = buildDraftPrompt({ codeRoot: CODE_ROOT, dataRoot: s.root, name: s.name, description: 'x' });
  assert.match(prompt, /trigger node's "label" SHORT/i);
  assert.match(prompt, /Every Friday 6 PM/);
  assert.match(prompt, /New email, every 5 min/);
  assert.match(prompt, /"note" node/);
  assert.doesNotMatch(prompt, /Describe the intended schedule or event in the trigger node's "label"/, 'the old sentence-inviting rule is gone');
});

test('a repair turn quotes the {graph, when} format so the repaired answer is wrapped too', async (t) => {
  const s = setup(t);
  const model = fakeModel([A(UNKNOWN_TYPE('demo'), { kind: 'manual' }), A(NOTIFY_GRAPH('demo'), { kind: 'schedule', schedule: 'daily at 9:00' })]);
  const out = await draft(s, model);
  assert.equal(out.valid, true, JSON.stringify(out.problems));
  assert.match(model.prompts[1], /ONLY the corrected \{"graph"/);
  assert.deepEqual(out.when, { kind: 'schedule', schedule: 'daily at 9:00' }, 'when comes from the answer that produced the returned graph');
});
