import { describe, it, expect } from 'vitest';

import {
  commitDraft, formOf, isGraphDraftStale, materialize, mergedForm, patchNode, problemList, typeOfNode, unsavedNodeIds,
  type GraphDraft, type NodePatches,
} from './draft-config';
import { CATALOG } from './node-catalog.fixture';
import type { FlowGraph } from './types';

/**
 * One draft, one save: node settings are pure transformations over the page's
 * single graph draft. The rules pinned here used to run at SAVE time inside the
 * inspector (`writeFor`); they now run on every edit so the canvas, the panels and
 * the toolbar Save all read the same graph.
 */

const GRAPH: FlowGraph = {
  id: 'triage', label: 'Triage',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'draft', kind: 'step', type: 'write', label: 'Draft', canFail: true, credential: 'main', config: { prompt: 'Summarise {{ trigger }}' } },
    { id: 'pick', kind: 'branch', type: 'decide', label: 'Pick', outputs: ['urgent', 'later', 'skip'], config: { prompt: 'Urgent?' } },
    { id: 'reply', kind: 'step', label: 'Reply' },
    { id: 'plain', kind: 'step', label: 'Plain', config: { limit: 5, note: 'hand written', on: true, nested: { a: 1 } } },
    { id: 'ask.model', kind: 'attachment', label: 'ask.model', config: { harness: 'pi', model: null } },
    { id: 'ask', kind: 'step', label: 'Ask', config: { agent: { access: 'read-only', cwd: null, prompt: 'Read', timeoutMinutes: 9 } } },
    { id: 'lone', kind: 'step', label: 'Lone', config: { agent: { access: 'read-only', cwd: null, prompt: 'x' } } },
  ],
  edges: [
    { from: 'wake', to: 'draft', kind: 'main', port: 0, inputPort: 0 },
    { from: 'draft', to: 'pick', kind: 'main', port: 0, inputPort: 0 },
    { from: 'pick', to: 'reply', kind: 'main', port: 0, inputPort: 0 },
    { from: 'reply', to: 'plain', kind: 'main', port: 0, inputPort: 0 },
    { from: 'plain', to: 'ask', kind: 'main', port: 0, inputPort: 0 },
    { from: 'ask.model', to: 'ask', kind: 'model', port: 0, inputPort: 0 },
  ],
};
const SERVER = { graph: GRAPH, mtimeMs: 10 };
const node = (g: FlowGraph, id: string) => g.nodes.find((n) => n.id === id)!;

describe('materialize: the graph a set of touched fields means', () => {
  it('with nothing touched is the topology itself', () => {
    const m = materialize(GRAPH, {}, CATALOG);
    expect(m.graph).toBe(GRAPH);
    expect(m.problems).toEqual({});
  });

  it('applies a label, and leaves every key the editor does not own alone', () => {
    const m = materialize(GRAPH, { draft: { label: 'Write it' } }, CATALOG);
    expect(node(m.graph, 'draft')).toEqual({ ...node(GRAPH, 'draft'), label: 'Write it' });
    expect(node(m.graph, 'draft').canFail).toBe(true);
    expect(node(m.graph, 'draft').credential).toBe('main');
  });

  it('keeps a scalar\'s TYPE: a number box becomes a number again, nested values ride through', () => {
    const m = materialize(GRAPH, { plain: { config: { limit: '12', on: false } } }, CATALOG);
    expect(node(m.graph, 'plain').config).toEqual({ limit: 12, note: 'hand written', on: false, nested: { a: 1 } });
  });

  it('a word in a number box keeps the graph\'s number, and is REPORTED naming the key', () => {
    const m = materialize(GRAPH, { plain: { label: 'P2', config: { limit: 'lots' } } }, CATALOG);
    expect((node(m.graph, 'plain').config as { limit: number }).limit).toBe(5);
    expect(node(m.graph, 'plain').label).toBe('P2');
    expect(m.problems['plain'].config).toMatch(/"limit" holds a number \(5\)/);
    expect(problemList(m.problems, m.graph)).toEqual([
      { nodeId: 'plain', label: 'P2', message: expect.stringMatching(/"limit" holds a number/) },
    ]);
  });

  it('rewrites the MODEL ATTACHMENT and spreads the step\'s agent config', () => {
    const m = materialize(GRAPH, { ask: { harness: 'claude-code', model: 'openai/gpt-x', access: 'full', cwd: 'C:/w', prompt: 'New' } }, CATALOG);
    expect(node(m.graph, 'ask.model').config).toEqual({ harness: 'claude-code', model: 'openai/gpt-x' });
    expect(node(m.graph, 'ask').config).toEqual({ agent: { access: 'full', cwd: 'C:/w', prompt: 'New', timeoutMinutes: 9 } });
    expect(m.graph.edges).toBe(GRAPH.edges);
  });

  it('an agent step with no attachment is refused, not written half-way', () => {
    const m = materialize(GRAPH, { lone: { harness: 'pi' } }, CATALOG);
    expect(m.problems['lone'].agent).toMatch(/has no model attachment/);
  });

  it('a typed node: the config is rebuilt from the catalog form, every other node is untouched', () => {
    const base = formOf(node(GRAPH, 'draft'), GRAPH, typeOfNode(node(GRAPH, 'draft'), CATALOG));
    const m = materialize(GRAPH, { draft: { typed: { ...base.typed, prompt: 'Rewrite', output: 'json' } } }, CATALOG);
    expect(node(m.graph, 'draft')).toMatchObject({ type: 'write', config: { prompt: 'Rewrite', output: 'json' } });
    for (const n of GRAPH.nodes.filter((x) => x.id !== 'draft')) expect(node(m.graph, n.id)).toBe(n);
  });

  it('a required typed setting emptied keeps the old config and names the field', () => {
    const m = materialize(GRAPH, { draft: { typed: { prompt: '' } } }, CATALOG);
    expect(node(m.graph, 'draft').config).toEqual({ prompt: 'Summarise {{ trigger }}' });
    expect(m.problems['draft'].typed['prompt']).toEqual(['Prompt is required.']);
    expect(m.problems['draft'].lines).toEqual(['Prompt: Prompt is required.']);
  });

  it('a decide\'s choices: an edge-free one may go; one with an edge is refused with the reason', () => {
    const ok = materialize(GRAPH, { pick: { outputs: [{ text: 'urgent', from: 0 }, { text: 'later', from: 1 }] } }, CATALOG);
    expect(node(ok.graph, 'pick').outputs).toEqual(['urgent', 'later']);

    const bad = materialize(GRAPH, { pick: { outputs: [{ text: 'later', from: 1 }, { text: 'skip', from: 2 }] } }, CATALOG);
    expect(bad.problems['pick'].choices).toMatch(/"urgent" cannot be removed: it leads to "reply"/);
    expect(node(bad.graph, 'pick').outputs).toEqual(['urgent', 'later', 'skip']);
  });

  it('ignores a touch on a node that is not there', () => {
    expect(materialize(GRAPH, { ghost: { label: 'x' } }, CATALOG).graph).toBe(GRAPH);
  });
});

describe('retry: the On failure controls as touched fields', () => {
  const withRetry: FlowGraph = {
    ...GRAPH,
    nodes: GRAPH.nodes.map((n) => (n.id === 'reply' ? { ...n, retry: { max: 3, waitMs: 5000 } } : n)),
  };

  it('formOf reads the graph: off (0) and 0 s without a retry, the tries and seconds with one', () => {
    expect(formOf(node(GRAPH, 'reply'), GRAPH, null)).toMatchObject({ retryMax: '0', retryWaitSec: '0' });
    expect(formOf(node(withRetry, 'reply'), withRetry, null)).toMatchObject({ retryMax: '3', retryWaitSec: '5' });
  });

  it('tries and seconds are written as { max, waitMs }, on an untyped step and a typed one', () => {
    const m = materialize(GRAPH, { reply: { retryMax: '2', retryWaitSec: '1.5' }, draft: { retryMax: '1' } }, CATALOG);
    expect(node(m.graph, 'reply').retry).toEqual({ max: 2, waitMs: 1500 });
    expect(node(m.graph, 'draft').retry).toEqual({ max: 1, waitMs: 0 });
    expect(m.problems).toEqual({});
  });

  it('a branch may carry it too', () => {
    const m = materialize(GRAPH, { pick: { retryMax: '2' } }, CATALOG);
    expect(node(m.graph, 'pick').retry).toEqual({ max: 2, waitMs: 0 });
  });

  it('OFF removes the field: absent, never { max: 0 }', () => {
    const m = materialize(withRetry, { reply: { retryMax: '0' } }, CATALOG);
    expect('retry' in node(m.graph, 'reply')).toBe(false);
    // the wait the owner had typed does not resurrect a retry
    const both = materialize(withRetry, { reply: { retryMax: '0', retryWaitSec: '9' } }, CATALOG);
    expect('retry' in node(both.graph, 'reply')).toBe(false);
  });

  it('changing only the wait keeps the tries the graph has', () => {
    const m = materialize(withRetry, { reply: { retryWaitSec: '30' } }, CATALOG);
    expect(node(m.graph, 'reply').retry).toEqual({ max: 3, waitMs: 30000 });
  });

  it('a wait that is not 0..60 seconds keeps the retry the graph has and is REPORTED', () => {
    for (const bad of ['abc', '-1', '61', '']) {
      const m = materialize(withRetry, { reply: { retryWaitSec: bad } }, CATALOG);
      expect(node(m.graph, 'reply').retry).toEqual({ max: 3, waitMs: 5000 });
      expect(m.problems['reply'].retry).toMatch(/wait must be a number of seconds from 0 to 60/);
      expect(problemList(m.problems, m.graph)[0].message).toMatch(/Retry wait/);
    }
  });

  it('tries outside off/1..5 are REPORTED, not written', () => {
    const m = materialize(GRAPH, { reply: { retryMax: '9' } }, CATALOG);
    expect('retry' in node(m.graph, 'reply')).toBe(false);
    expect(m.problems['reply'].retry).toMatch(/1 to 5/);
  });

  it('typing back to the value the graph has leaves the draft clean, and every other key rides through', () => {
    expect(commitDraft(null, { patches: { reply: { retryMax: '3', retryWaitSec: '5' } } }, { graph: withRetry, mtimeMs: 1 }, CATALOG)).toBeNull();
    const m = materialize(withRetry, { reply: { label: 'R' } }, CATALOG);
    expect(node(m.graph, 'reply').retry).toEqual({ max: 3, waitMs: 5000 });
  });
});

describe('commitDraft: the single draft', () => {
  it('is null while nothing differs, and a touched field makes it a draft with the file\'s mtime as its base', () => {
    expect(commitDraft(null, { patches: {} }, SERVER, CATALOG)).toBeNull();
    const d = commitDraft(null, { patches: patchNode({}, 'plain', { label: 'P' }) }, SERVER, CATALOG)!;
    expect(d.baseMtimeMs).toBe(10);
    expect(d.patches).toEqual({ plain: { label: 'P' } });
    expect(d.graph).toBe(GRAPH);
  });

  it('a field typed back to the graph\'s own value drops the draft -- so an old base cannot go stale later', () => {
    const d1 = commitDraft(null, { patches: patchNode({}, 'plain', { label: 'P' }) }, SERVER, CATALOG)!;
    expect(commitDraft(d1, { patches: patchNode(d1.patches, 'plain', { label: 'Plain' }) }, { graph: GRAPH, mtimeMs: 99 }, CATALOG)).toBeNull();
  });

  it('keeps a half-typed value that only LOOKS equal once coerced ("5." while the graph has 5)', () => {
    const d = commitDraft(null, { patches: patchNode({}, 'plain', { config: { limit: '5.' } }) }, SERVER, CATALOG)!;
    expect(d.patches['plain'].config).toEqual({ limit: '5.' });
  });

  it('keeps the base of the FIRST edit through every later one, topology or settings', () => {
    const d1 = commitDraft(null, { patches: patchNode({}, 'plain', { label: 'P' }) }, SERVER, CATALOG)!;
    const moved = { graph: GRAPH, mtimeMs: 55 };
    const d2 = commitDraft(d1, { graph: { ...GRAPH, nodes: GRAPH.nodes.filter((n) => n.id !== 'reply'), edges: [] } }, moved, CATALOG)!;
    expect(d2.baseMtimeMs).toBe(10);
    expect(d2.patches).toEqual({ plain: { label: 'P' } });
  });

  it('a topology edit carries the touched fields along, and drops those of a removed node', () => {
    const d1 = commitDraft(null, { patches: { ...patchNode({}, 'plain', { label: 'P' }), ...patchNode({}, 'reply', { label: 'R' }) } }, SERVER, CATALOG)!;
    const without = { ...GRAPH, nodes: GRAPH.nodes.filter((n) => n.id !== 'reply'), edges: GRAPH.edges.filter((e) => e.from !== 'reply' && e.to !== 'reply') };
    const d2 = commitDraft(d1, { graph: without }, SERVER, CATALOG)!;
    expect(Object.keys(d2.patches)).toEqual(['plain']);
  });

  it('merges config keys of the same node instead of replacing the object', () => {
    const p = patchNode(patchNode({}, 'plain', { config: { limit: '6' } }), 'plain', { config: { note: 'n' } });
    expect(p['plain'].config).toEqual({ limit: '6', note: 'n' });
  });
});

describe('what a draft says about itself', () => {
  const touched = (): GraphDraft => commitDraft(null, { patches: patchNode({}, 'plain', { label: 'P' }) }, SERVER, CATALOG)!;

  it('is stale when the file moved, even if only settings were touched', () => {
    expect(isGraphDraftStale(touched(), { graph: GRAPH, mtimeMs: 10 })).toBe(false);
    expect(isGraphDraftStale(touched(), { graph: GRAPH, mtimeMs: 11 })).toBe(true);
    expect(isGraphDraftStale(null, { graph: GRAPH, mtimeMs: 11 })).toBe(false);
  });

  it('marks the touched nodes and the nodes new in the topology, and nothing else', () => {
    const d = touched();
    const added: FlowGraph = { ...d.graph, nodes: [...d.graph.nodes, { id: 'fresh', kind: 'step', label: 'fresh' }] };
    const ids = unsavedNodeIds(GRAPH, { ...d, graph: added });
    expect([...ids].sort()).toEqual(['fresh', 'plain']);
    expect(unsavedNodeIds(GRAPH, null).size).toBe(0);
  });

  it('mergedForm lays the touched fields over the graph\'s form', () => {
    const base = formOf(node(GRAPH, 'plain'), GRAPH, null);
    const patches: NodePatches = { plain: { label: 'P', config: { limit: '9' } } };
    const form = mergedForm(base, patches['plain']);
    expect(form.label).toBe('P');
    expect(form.config).toEqual({ limit: '9', note: 'hand written', on: true });
  });
});
