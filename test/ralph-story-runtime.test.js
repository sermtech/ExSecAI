/**
 * Per-story / per-PRD model and harness selection.
 *
 * Two granularities of one mechanism:
 *   - a `## Defaults` section before the stories sets the whole PRD's model/harness
 *   - a bare `Model:` / `Harness:` line inside a story section overrides it for
 *     that story only
 *
 * The cascade is story > PRD defaults > CLI (`--model` / `--agent`). With none
 * of the new fields present, resolution must return exactly the CLI values, so
 * an existing PRD runs byte-identically to before this feature.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const mod = await import('../scripts/ralph/ralph.ts');
const {
  parsePrd,
  parsePrdDefaults,
  normalizeHarness,
  resolveStoryRuntime,
  classifyModelSpec,
  parsePiModelIds,
  makeAdapter,
  PiAdapter,
  ClaudeAdapter,
  GenericAdapter,
} = mod;

const PRD_WITH_DEFAULTS = [
  '# PRD: Mixed Model Feature',
  '',
  '## Defaults',
  'Model: anthropic/claude-sonnet-4-6',
  'Harness: claude',
  '',
  '## Stories',
  '',
  '### US-001: Research the prior art [Priority: 1]',
  'Read around before anything is built.',
  'Model: anthropic/claude-haiku-4-5',
  '',
  '- [ ] Findings written to notes.md',
  '',
  '### US-002: Implement the hard part [Priority: 2]',
  'Model: anthropic/claude-opus-5',
  'Harness: pi',
  '',
  '- [ ] It works',
  '',
  '### US-003: Tidy up [Priority: 3]',
  'Inherits the PRD defaults.',
  '',
  '- [ ] Tidy',
  '',
].join('\n');

const PRD_NO_FIELDS = [
  '# PRD: Ordinary',
  '',
  '## Stories',
  '',
  '### US-001: Only Story [Priority: 1]',
  '- [ ] Something',
  '',
].join('\n');

describe('ralph per-story runtime selection', () => {

  describe('parsePrd -- per-story Model:/Harness:', () => {
    it('reads a story-level Model: line', () => {
      const stories = parsePrd(PRD_WITH_DEFAULTS);
      assert.equal(stories[0].id, 'US-001');
      assert.equal(stories[0].model, 'anthropic/claude-haiku-4-5');
    });

    it('reads a story-level Harness: line', () => {
      const stories = parsePrd(PRD_WITH_DEFAULTS);
      assert.equal(stories[1].id, 'US-002');
      assert.equal(stories[1].model, 'anthropic/claude-opus-5');
      assert.equal(stories[1].harness, 'pi');
    });

    it('leaves both undefined on a story that declares neither', () => {
      const stories = parsePrd(PRD_WITH_DEFAULTS);
      assert.equal(stories[2].id, 'US-003');
      assert.equal(stories[2].model, undefined);
      assert.equal(stories[2].harness, undefined);
    });

    it('does not leak one story\'s model into the next', () => {
      const stories = parsePrd(PRD_WITH_DEFAULTS);
      assert.equal(stories[0].harness, undefined); // US-001 set Model: only
    });

    it('ignores a Model: line that is a checkbox, not a directive', () => {
      const prd = [
        '### US-001: Story [Priority: 1]',
        '- [ ] Model: pick one and write it down',
      ].join('\n');
      const stories = parsePrd(prd);
      assert.equal(stories[0].model, undefined);
      assert.equal(stories[0].checkboxes.length, 1);
    });

    it('handles CRLF line endings', () => {
      const stories = parsePrd(PRD_WITH_DEFAULTS.replace(/\n/g, '\r\n'));
      assert.equal(stories[1].model, 'anthropic/claude-opus-5');
      assert.equal(stories[1].harness, 'pi');
    });

    it('does not absorb directives from a later ## section', () => {
      // A story runs until the next `### US-` OR the next `## ` heading. Without
      // the second boundary a trailing `## Defaults` block was attributed to the
      // LAST story as well, and since the later match won it OVERWROTE that
      // story's own Model: -- inverting the documented story > defaults order.
      const prd = [
        '### US-001: Story with its own model [Priority: 1]',
        'Model: anthropic/claude-haiku-4-5',
        '- [ ] a',
        '',
        '## Defaults',
        'Model: anthropic/claude-opus-5',
      ].join('\n');
      const [story] = parsePrd(prd);
      assert.equal(story.model, 'anthropic/claude-haiku-4-5');
    });

    it('does not absorb a Review: directive from a later ## section', () => {
      const prd = [
        '### US-001: Story [Priority: 1]',
        '- [ ] a',
        '',
        '## Notes',
        'Review: llm-judge',
      ].join('\n');
      const [story] = parsePrd(prd);
      assert.equal(story.review, undefined);
    });
  });

  describe('trailing ## Defaults still loses to the story field', () => {
    it('keeps story > defaults precedence wherever ## Defaults sits', () => {
      const prd = [
        '### US-001: Story with its own model [Priority: 1]',
        'Model: anthropic/claude-haiku-4-5',
        '- [ ] a',
        '',
        '## Defaults',
        'Model: anthropic/claude-opus-5',
      ].join('\n');
      const [story] = parsePrd(prd);
      const r = resolveStoryRuntime(story, parsePrdDefaults(prd), { harness: 'pi' });
      assert.equal(r.model, 'anthropic/claude-haiku-4-5');
    });
  });

  describe('parsePrdDefaults -- PRD-level ## Defaults section', () => {
    it('reads Model: and Harness: from the Defaults section', () => {
      const d = parsePrdDefaults(PRD_WITH_DEFAULTS);
      assert.equal(d.model, 'anthropic/claude-sonnet-4-6');
      assert.equal(d.harness, 'claude');
    });

    it('returns an empty object when there is no Defaults section', () => {
      assert.deepEqual(parsePrdDefaults(PRD_NO_FIELDS), {});
    });

    it('does not read a Model: line that belongs to a story', () => {
      const prd = [
        '# PRD',
        '',
        '### US-001: Story [Priority: 1]',
        'Model: anthropic/claude-opus-5',
        '- [ ] x',
      ].join('\n');
      assert.deepEqual(parsePrdDefaults(prd), {});
    });

    it('stops at the next ## section', () => {
      const prd = [
        '## Defaults',
        'Model: anthropic/claude-sonnet-4-6',
        '',
        '## Verification',
        'Command: npm test',
        '',
        '### US-001: Story [Priority: 1]',
        '- [ ] x',
      ].join('\n');
      const d = parsePrdDefaults(prd);
      assert.equal(d.model, 'anthropic/claude-sonnet-4-6');
      assert.equal(d.harness, undefined);
    });

    it('handles CRLF line endings', () => {
      const d = parsePrdDefaults(PRD_WITH_DEFAULTS.replace(/\n/g, '\r\n'));
      assert.equal(d.model, 'anthropic/claude-sonnet-4-6');
      assert.equal(d.harness, 'claude');
    });

    it('stops at a ### story heading, not only at a ## section', () => {
      // A PRD with no `## Stories` heading puts `### US-001` directly after the
      // Defaults block. Stopping only at `## ` let the section run to EOF and
      // swallow every story's directives, so the LAST story's Harness: silently
      // became the PRD default.
      const prd = [
        '## Defaults',
        'Harness: claude',
        '',
        '### US-001: First [Priority: 1]',
        '- [ ] a',
        '',
        '### US-002: Second [Priority: 2]',
        'Harness: pi',
        '- [ ] b',
      ].join('\n');
      const d = parsePrdDefaults(prd);
      assert.equal(d.harness, 'claude');
      assert.equal(d.model, undefined);
    });

    it('a story with no harness inherits the PRD default, not a sibling\'s', () => {
      const prd = [
        '## Defaults',
        'Harness: claude',
        '',
        '### US-001: First [Priority: 1]',
        '- [ ] a',
        '',
        '### US-002: Second [Priority: 2]',
        'Harness: pi',
        '- [ ] b',
      ].join('\n');
      const [first] = parsePrd(prd);
      const r = resolveStoryRuntime(first, parsePrdDefaults(prd), { harness: 'pi' });
      assert.equal(r.harness, 'claude');
    });
  });

  describe('normalizeHarness', () => {
    it('passes through the three ralph harness names', () => {
      assert.equal(normalizeHarness('pi'), 'pi');
      assert.equal(normalizeHarness('claude'), 'claude');
      assert.equal(normalizeHarness('generic'), 'generic');
    });

    it('accepts claude-code as an alias for claude', () => {
      // GAN mode and scripts/core/agent-harness.js spell it claude-code; the
      // ralph CLI spells it claude. A PRD may use either.
      assert.equal(normalizeHarness('claude-code'), 'claude');
    });

    it('is case and whitespace insensitive', () => {
      assert.equal(normalizeHarness('  Claude-Code '), 'claude');
    });

    it('throws on an unknown harness, naming the legal ones', () => {
      assert.throws(() => normalizeHarness('gpt-5'), /gpt-5/);
      assert.throws(() => normalizeHarness('gpt-5'), /pi/);
    });
  });

  describe('resolveStoryRuntime -- the cascade', () => {
    const cli = { model: 'anthropic/claude-sonnet-4-6', harness: 'pi' };

    it('prefers the story field over everything', () => {
      const [story] = parsePrd(PRD_WITH_DEFAULTS);
      const defaults = parsePrdDefaults(PRD_WITH_DEFAULTS);
      const r = resolveStoryRuntime(story, defaults, cli);
      assert.equal(r.model, 'anthropic/claude-haiku-4-5');
    });

    it('falls back to the PRD defaults when the story is silent', () => {
      const stories = parsePrd(PRD_WITH_DEFAULTS);
      const defaults = parsePrdDefaults(PRD_WITH_DEFAULTS);
      const r = resolveStoryRuntime(stories[2], defaults, cli);
      assert.equal(r.model, 'anthropic/claude-sonnet-4-6');
      assert.equal(r.harness, 'claude');
    });

    it('resolves model and harness INDEPENDENTLY', () => {
      // US-001 sets Model: only -- its harness must come from the PRD default,
      // not be dragged along by the model it did set.
      const [story] = parsePrd(PRD_WITH_DEFAULTS);
      const defaults = parsePrdDefaults(PRD_WITH_DEFAULTS);
      const r = resolveStoryRuntime(story, defaults, cli);
      assert.equal(r.model, 'anthropic/claude-haiku-4-5');
      assert.equal(r.harness, 'claude');
    });

    it('returns exactly the CLI values when no new field exists anywhere', () => {
      const [story] = parsePrd(PRD_NO_FIELDS);
      const r = resolveStoryRuntime(story, {}, cli);
      assert.equal(r.model, 'anthropic/claude-sonnet-4-6');
      assert.equal(r.harness, 'pi');
    });

    it('leaves model undefined when the CLI set none either', () => {
      // undefined means "the harness's own default" -- it must NOT become a
      // string, or PiAdapter would try to resolve a model named "undefined".
      const [story] = parsePrd(PRD_NO_FIELDS);
      const r = resolveStoryRuntime(story, {}, { model: undefined, harness: 'pi' });
      assert.equal(r.model, undefined);
      assert.equal(r.harness, 'pi');
    });

    it('normalizes a claude-code harness declared in the PRD', () => {
      const [story] = parsePrd(PRD_NO_FIELDS);
      const r = resolveStoryRuntime(story, { harness: 'claude-code' }, cli);
      assert.equal(r.harness, 'claude');
    });

    it('throws on an unknown story harness', () => {
      const prd = [
        '### US-001: Story [Priority: 1]',
        'Harness: gpt-5',
        '- [ ] x',
      ].join('\n');
      const [story] = parsePrd(prd);
      assert.throws(() => resolveStoryRuntime(story, {}, cli), /US-001/);
    });
  });

  describe('classifyModelSpec -- what --dry-run reports per story', () => {
    const declared = new Set(['claudebridge-local/claude-haiku-4-5', 'llama-swap/foo/bar']);

    it('says so when no model is pinned', () => {
      assert.match(classifyModelSpec('pi', undefined, declared), /harness default/i);
    });

    it('confirms a pi model that the registry declares', () => {
      const s = classifyModelSpec('pi', 'claudebridge-local/claude-haiku-4-5', declared);
      assert.match(s, /declared/i);
      assert.doesNotMatch(s, /NOT/);
    });

    it('flags a pi model the registry does not declare', () => {
      // The exact trap: `anthropic/...` looks right and is not a pi provider.
      const s = classifyModelSpec('pi', 'anthropic/claude-haiku-4-5', declared);
      assert.match(s, /NOT in the pi registry/);
    });

    it('does not claim certainty about a missing pi model', () => {
      // Extensions can register providers at runtime, so absence from
      // models.json is a warning, never a verdict.
      assert.match(classifyModelSpec('pi', 'anthropic/x', declared), /extension/i);
    });

    it('admits when the registry could not be read', () => {
      const s = classifyModelSpec('pi', 'anything/at-all', null);
      assert.match(s, /could not read/i);
      assert.doesNotMatch(s, /NOT in the pi registry/);
    });

    it('explains that claude strips the provider prefix', () => {
      const s = classifyModelSpec('claude', 'anthropic/claude-haiku-4-5', declared);
      assert.match(s, /claude-haiku-4-5/);
      assert.match(s, /prefix/i);
      // It must NOT be reported as missing -- the pi registry is irrelevant here.
      assert.doesNotMatch(s, /NOT in the pi registry/);
    });

    it('reports that the generic adapter IGNORES the model entirely', () => {
      // GenericAdapter.execute never reads modelSpec. Saying nothing would leave
      // a Model: line looking effective when it does nothing at all.
      assert.match(classifyModelSpec('generic', 'anything/at-all', declared), /ignore/i);
    });
  });

  describe('parsePiModelIds', () => {
    it('flattens providers into provider/id strings', () => {
      const ids = parsePiModelIds({
        providers: {
          'claudebridge-local': { models: [{ id: 'claude-haiku-4-5' }, { id: 'claude-opus-4-8' }] },
          'llama-swap': { models: [{ id: 'foo/bar' }] },
        },
      });
      assert.ok(ids.has('claudebridge-local/claude-haiku-4-5'));
      assert.ok(ids.has('claudebridge-local/claude-opus-4-8'));
      // A model id keeping its own slash must survive intact.
      assert.ok(ids.has('llama-swap/foo/bar'));
      assert.equal(ids.size, 3);
    });

    it('returns an empty set for junk rather than throwing', () => {
      assert.equal(parsePiModelIds(null).size, 0);
      assert.equal(parsePiModelIds({}).size, 0);
      assert.equal(parsePiModelIds({ providers: { x: {} } }).size, 0);
    });
  });

  describe('makeAdapter', () => {
    it('builds each adapter by name', () => {
      assert.ok(makeAdapter('pi') instanceof PiAdapter);
      assert.ok(makeAdapter('claude') instanceof ClaudeAdapter);
      assert.ok(makeAdapter('generic', 'mycmd') instanceof GenericAdapter);
    });

    it('refuses generic without a command instead of silently degrading', () => {
      assert.throws(() => makeAdapter('generic'), /generic-cmd/);
    });

    it('throws on an unknown harness', () => {
      assert.throws(() => makeAdapter('gpt-5'), /gpt-5/);
    });
  });
});
