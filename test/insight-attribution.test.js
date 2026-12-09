/**
 * P6, half A -- insight ATTRIBUTION (`docs/plans/2026-08-18-expert-page-design.md`).
 *
 * The read half shipped at P2: `parseInsightSections` surfaces an `agent` field
 * and `GET /api/agents/:name/insights` filters on it. Nothing wrote it, so the
 * Learned panel was permanently empty. This file covers the write half.
 *
 * THE CONTRACT THAT MUST NOT MOVE: the ABSENCE of `- Agent:` means
 * "unattributed" (`agent: null`), which is the state all 334 live insights are
 * in. So an unknown agent omits the LINE -- never an empty value, never a
 * placeholder -- and a prompt generated without an agent must be BYTE-IDENTICAL
 * to the one this code produced before P6. `fixtures/p6-baseline.json` was
 * captured from the pre-P6 sources by `fixtures/p6-capture-baseline.mjs`.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import { fileURLToPath } from 'url';
import {
  generateReflectionPrompt,
  generateChatReflectionPrompt,
  generateLiveAssistReflectionPrompt,
  parseInsights,
} from '../scripts/supervisor/self-evolution.js';
import { parseTaskField } from '../scripts/core/parse-task.js';
import agentsRouter from '../scripts/dashboard/server/routes/agent/agents.js';
import { writePack } from './helpers/agent-pack-fixture.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const baseline = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'p6-baseline.json'), 'utf8'));

/** Same normalisation the capture used: today's date and the clock-derived id. */
const scrub = (s) => s.replace(/ins_\d+/g, 'ins_FIXED').replace(/\d{4}-\d{2}-\d{2}/g, 'DATE');

// --- the line itself --------------------------------------------------------

test('a task reflection names the agent that ran the task', () => {
  const prompt = generateReflectionPrompt('my-task', 'Completed', '42.5', '$0.03', {
    agentName: 'briefing-compiler',
  });
  assert.match(prompt, /^- Agent: briefing-compiler$/m);
});

test('a live-assist reflection names the agent the session was configured with', () => {
  const prompt = generateLiveAssistReflectionPrompt(10, '300.0', { agentName: 'rich' });
  assert.match(prompt, /^- Agent: rich$/m);
});

test('the Agent line sits inside the insights.md template, not the skills.md one', () => {
  const prompt = generateReflectionPrompt('t', 'Completed', '1', 'N/A', { agentName: 'doc' });
  const insightsTemplate = prompt.slice(prompt.indexOf('evolution/insights.md'));
  const skillsTemplate = prompt.slice(
    prompt.indexOf('knowledge/skills.md'),
    prompt.indexOf('evolution/insights.md')
  );
  assert.match(insightsTemplate, /^- Agent: doc$/m);
  assert.ok(!/^- Agent:/m.test(skillsTemplate),
    'skills.md is a permanent reference the insights parser never reads');
});

// --- absence means unattributed --------------------------------------------

test('no agent emits NO Agent line at all -- not an empty one, not a placeholder', () => {
  for (const prompt of [
    generateReflectionPrompt('my-task', 'Completed', '42.5', '$0.03'),
    generateChatReflectionPrompt(5, '120.0'),
    generateLiveAssistReflectionPrompt(10, '300.0'),
  ]) {
    assert.ok(!/Agent:/.test(prompt), 'absence must stay absence');
  }
});

test('a blank or whitespace agent name is an absent one', () => {
  for (const agentName of ['', '   ', null, undefined]) {
    const prompt = generateReflectionPrompt('t', 'Completed', '1', 'N/A', { agentName });
    assert.ok(!/Agent:/.test(prompt), `"${agentName}" must not produce a line`);
  }
});

// --- THE CRITICAL TEST: byte-identity with the pre-P6 prompt ---------------

test('without an agent, every reflection prompt is BYTE-IDENTICAL to the pre-P6 one', () => {
  assert.equal(
    scrub(generateReflectionPrompt('my-task', 'Completed', '42.5', '$0.03')),
    baseline.reflectionPrompts.task
  );
  assert.equal(
    scrub(generateReflectionPrompt('my-task', 'Completed', '42.5', '$0.03', { includeUserLearning: true })),
    baseline.reflectionPrompts.taskWithUserLearning
  );
  assert.equal(scrub(generateChatReflectionPrompt(5, '120.0')), baseline.reflectionPrompts.chat);
  assert.equal(
    scrub(generateLiveAssistReflectionPrompt(10, '300.0')),
    baseline.reflectionPrompts.liveAssist
  );
});

test('chat reflection is byte-identical WITH an agentName option too -- chat is deliberately unattributed', () => {
  // Documented decision, not an oversight: chat has no stored current agent, so
  // there is nothing truthful to pass. The option is not accepted, and passing
  // one changes nothing.
  assert.equal(
    scrub(generateChatReflectionPrompt(5, '120.0', { agentName: 'doc' })),
    baseline.reflectionPrompts.chat
  );
});

// --- round-trip: the shape the prompt dictates parses back -----------------

/**
 * Build an insight document out of the TEMPLATE the prompt itself hands the
 * model, rather than out of a shape hand-written here. If the two ever disagree
 * the round-trip is measuring the wrong thing.
 */
function documentFromPrompt(prompt, { type, title, body }) {
  const marker = 'in this format:\n';
  const at = prompt.indexOf(marker, prompt.indexOf('evolution/insights.md'));
  assert.notEqual(at, -1, 'the prompt must carry an insights.md template');
  const rest = prompt.slice(at + marker.length);
  const template = rest.slice(0, rest.indexOf('\n\n[1-3 sentence description]'));
  return template
    .replace('## [Type]: [Short Title]', `## ${type}: ${title}`)
    + `\n\n${body}\n`;
}

test('an insight written in the templates own shape parses back with a non-null agent', () => {
  const prompt = generateReflectionPrompt('daily-brief', 'Completed', '9', 'N/A', {
    agentName: 'briefing-compiler',
  });
  const memoryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p6-roundtrip-'));
  fs.mkdirSync(path.join(memoryDir, 'evolution'), { recursive: true });
  fs.writeFileSync(
    path.join(memoryDir, 'evolution', 'insights.md'),
    documentFromPrompt(prompt, { type: 'Pattern', title: 'Batch the fetch', body: 'One call beats ten.' })
  );

  const parsed = parseInsights(memoryDir);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].agent, 'briefing-compiler');
  assert.equal(parsed[0].type, 'Pattern');
  assert.equal(parsed[0].title, 'Batch the fetch');
  assert.equal(parsed[0].context, 'daily-brief');
  assert.equal(parsed[0].score, 0);
  assert.equal(parsed[0].uses, 0);
});

test('the same shape written by an unattributed run parses back as agent null', () => {
  const prompt = generateReflectionPrompt('daily-brief', 'Completed', '9', 'N/A');
  const memoryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p6-roundtrip-'));
  fs.mkdirSync(path.join(memoryDir, 'evolution'), { recursive: true });
  fs.writeFileSync(
    path.join(memoryDir, 'evolution', 'insights.md'),
    documentFromPrompt(prompt, { type: 'Failure', title: 'Do not retry', body: 'It was already applied.' })
  );

  const parsed = parseInsights(memoryDir);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].agent, null);
});

// --- end to end: template -> disk -> GET /api/agents/:name/insights --------

const servers = [];
after(() => { for (const s of servers) s.close(); });

test('END TO END: an insight written from the reflection template is served by the experts endpoint', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p6-e2e-'));
  const agentsDir = path.join(root, 'AGENTS');
  const memoryDir = path.join(root, 'MEMORY');
  const configDir = path.join(root, 'CONFIG');
  fs.mkdirSync(agentsDir, { recursive: true });
  fs.mkdirSync(path.join(memoryDir, 'evolution'), { recursive: true });
  fs.mkdirSync(path.join(memoryDir, 'knowledge'), { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  writePack(agentsDir, 'briefing-compiler', { persona: 'Compiles briefs.' });
  fs.writeFileSync(path.join(configDir, 'advanced-settings.json'), '{}');

  // The supervisor's own call shape, through the supervisor's own reader:
  // `parseTaskField(task.content, 'Agent')` is literally what agentNameForScope is.
  const taskContent = 'Status: Pending\nAgent: briefing-compiler\n';
  const agentName = parseTaskField(taskContent, 'Agent');
  const prompt = generateReflectionPrompt('daily-brief', 'Completed', '9', 'N/A', { agentName });

  // Two insights: one this agent produced, one that predates attribution.
  fs.writeFileSync(path.join(memoryDir, 'evolution', 'insights.md'),
    documentFromPrompt(prompt, { type: 'Pattern', title: 'Batch the fetch', body: 'One call beats ten.' })
    + '\n'
    + documentFromPrompt(
      generateReflectionPrompt('older', 'Completed', '1', 'N/A'),
      { type: 'Pattern', title: 'Legacy', body: 'Written before attribution existed.' }
    ));

  const app = express();
  app.use(express.json());
  app.use('/api/agents', agentsRouter(agentsDir, {
    homedir: root, configDir, memoryDir, projectRoot: root,
    skillsDirs: [],
  }));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;

  const res = await fetch(`${base}/api/agents/briefing-compiler/insights`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.insights.length, 1);
  assert.equal(body.insights[0].agent, 'briefing-compiler');
  assert.equal(body.insights[0].title, 'Batch the fetch');
  assert.equal(body.unattributedCount, 1);
});
