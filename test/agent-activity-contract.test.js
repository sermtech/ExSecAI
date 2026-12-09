/**
 * THE HARNESS CONTRACT for agent activity (docs/plans/2026-09-28-agent-activity.md
 * section 10). Every harness in `AGENT_HARNESSES` must have:
 *   - an entry in HARNESS_TRANSLATORS below (how to replay its recorded fixtures
 *     through its translator, and its declared `capabilities.activity`), and
 *   - at least one recorded fixture under test/fixtures/agent-activity/<harness>/.
 * Adding a harness (opencode, ...) without both FAILS here -- that is the point:
 * the activity layer (recorder, client reducer, UI) needs no change for a new
 * harness, so this is the one place its conformance is proved.
 *
 * Each fixture's normalized events are checked for shape, ordering, and agreement
 * with the declared capabilities, then run through the real recorder.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { AGENT_HARNESSES } from '../scripts/core/agent-harness.js';
import { createActivityRecorder, isActivityEvent } from '../scripts/core/agent-activity.js';
import { translatePiEvent, PI_ACTIVITY_CAPABILITIES } from '../scripts/dashboard/server/lib/backends/pi-translate.js';
import { createClaudeTranslator, CLAUDE_ACTIVITY_CAPABILITIES } from '../scripts/dashboard/server/lib/backends/claude-translate.js';

const FIXTURE_ROOT = path.join(import.meta.dirname, 'fixtures', 'agent-activity');

/**
 * harness -> { capabilities, replay(lines) -> normalized events }.
 * `lines` are the fixture's parsed JSONL lines, in order.
 */
const HARNESS_TRANSLATORS = {
  'pi': {
    capabilities: PI_ACTIVITY_CAPABILITIES,
    // pi fixtures wrap each raw SDK session event as {t, event}.
    replay: (lines) => lines.flatMap((l) => translatePiEvent(l.event)),
  },
  'claude-code': {
    capabilities: CLAUDE_ACTIVITY_CAPABILITIES,
    // claude fixtures are raw CLI stdout lines; one translator per stream.
    replay: (lines) => {
      const t = createClaudeTranslator();
      return lines.flatMap((l) => t.translate(l));
    },
  },
};

function fixturesOf(harness) {
  const dir = path.join(FIXTURE_ROOT, harness);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => ({
    file: f,
    lines: fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)),
  }));
}

/** Shape of each normalized activity event, per the frozen contract. Returns an error string or null. */
function shapeError(e) {
  const str = (v) => typeof v === 'string';
  switch (e.type) {
    case 'thinking_start': return null;
    case 'thinking_delta': return str(e.delta) ? null : 'thinking_delta.delta must be a string';
    case 'thinking_end':
      if (e.redacted !== undefined && e.redacted !== true) return 'thinking_end.redacted must be true or absent';
      if (e.tokens !== undefined && typeof e.tokens !== 'number') return 'thinking_end.tokens must be a number';
      return null;
    case 'tool_start':
      if (!str(e.stepId) || !e.stepId) return 'tool_start.stepId must be a non-empty string';
      if (!str(e.tool) || !e.tool) return 'tool_start.tool must be a non-empty string';
      if (!('input' in e)) return 'tool_start must carry input (null when unknown)';
      return null;
    case 'tool_update':
      return str(e.stepId) && str(e.output) ? null : 'tool_update needs stepId and a string output';
    case 'tool_end':
      if (!str(e.stepId)) return 'tool_end.stepId must be a string';
      if (e.outcome !== 'ok' && e.outcome !== 'error') return 'tool_end.outcome must be ok|error';
      if (e.output !== undefined && !str(e.output)) return 'tool_end.output must be a string when present';
      return null;
    default: return null;
  }
}

test('every registered harness has a translator entry and recorded fixtures', () => {
  for (const harness of AGENT_HARNESSES) {
    assert.ok(HARNESS_TRANSLATORS[harness], `harness "${harness}" has no entry in HARNESS_TRANSLATORS -- add its translator (plan section 5, "Adding a harness")`);
    assert.ok(fixturesOf(harness).length > 0, `harness "${harness}" has no recorded fixtures under test/fixtures/agent-activity/${harness}/`);
  }
  for (const harness of Object.keys(HARNESS_TRANSLATORS)) {
    assert.ok(AGENT_HARNESSES.includes(harness), `HARNESS_TRANSLATORS lists "${harness}", which is not a registered harness`);
  }
});

for (const harness of AGENT_HARNESSES) {
  const entry = HARNESS_TRANSLATORS[harness];
  if (!entry) continue; // reported by the test above
  const caps = entry.capabilities;

  test(`${harness}: declared capabilities.activity is well formed`, () => {
    assert.ok(['text', 'redacted', 'none'].includes(caps.thinking), 'thinking must be text|redacted|none');
    for (const k of ['toolInput', 'toolOutput', 'toolProgress']) assert.equal(typeof caps[k], 'boolean', k);
  });

  for (const { file, lines } of fixturesOf(harness)) {
    test(`${harness}/${file}: normalized events conform and agree with the declared capabilities`, () => {
      const events = entry.replay(lines).filter(isActivityEvent);
      assert.ok(events.length > 0, 'the fixture produced no activity events');

      const started = new Set();
      const ended = new Set();
      for (const e of events) {
        const err = shapeError(e);
        assert.equal(err, null, `${err}: ${JSON.stringify(e).slice(0, 200)}`);
        if (e.type === 'tool_start') {
          assert.ok(!started.has(e.stepId), `duplicate tool_start for ${e.stepId}`);
          started.add(e.stepId);
        }
        if (e.type === 'tool_update' || e.type === 'tool_end') {
          assert.ok(started.has(e.stepId), `${e.type} for ${e.stepId} before its tool_start`);
          assert.ok(!ended.has(e.stepId), `${e.type} for ${e.stepId} after its tool_end`);
        }
        if (e.type === 'tool_end') ended.add(e.stepId);
        // What a harness emits must match what it declares -- the UI trusts the declaration.
        if (e.type === 'thinking_delta') assert.equal(caps.thinking, 'text', 'thinking_delta from a harness that does not declare thinking:text');
        if (e.type === 'thinking_end' && e.redacted) assert.equal(caps.thinking, 'redacted', 'redacted thinking from a harness that does not declare thinking:redacted');
        if (e.type === 'tool_update') assert.equal(caps.toolProgress, true, 'tool_update from a harness that does not declare toolProgress');
      }
      assert.deepEqual([...started].filter((id) => !ended.has(id)), [], 'every started tool must end within the fixture');

      // A declared capability must be observable in the recorded fixtures.
      const toolStarts = events.filter((e) => e.type === 'tool_start');
      if (caps.toolInput && toolStarts.length) {
        assert.ok(toolStarts.some((e) => e.input !== null && e.input !== undefined), 'toolInput declared but no tool_start carried input');
      }
      const toolEnds = events.filter((e) => e.type === 'tool_end');
      if (caps.toolOutput && toolEnds.length) {
        assert.ok(toolEnds.some((e) => typeof e.output === 'string'), 'toolOutput declared but no tool_end carried output');
      }

      // And the real recorder turns it into a record with an item per tool.
      const rec = createActivityRecorder({ harness, reported: caps, now: () => 1000 });
      for (const e of events) rec.apply(e);
      const record = rec.finish('full');
      assert.ok(record, 'the recorder produced no record');
      assert.equal(record.items.filter((i) => i.kind === 'tool').length, started.size);
    });
  }
}
