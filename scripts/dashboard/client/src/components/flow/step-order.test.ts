import { describe, it, expect } from 'vitest';
import { stepLevels } from './step-order';
import type { FlowGraph } from '../../lib/types';

const e = (from: string, to: string, kind: 'main' | 'error' | 'model' = 'main') => ({ from, to, kind, port: 0, inputPort: 0 }) as FlowGraph['edges'][number];

describe('stepLevels: the phone steps list, in the order the canvas draws them', () => {
  it('groups nodes by their depth from the trigger, siblings together in declaration order', () => {
    const g: FlowGraph = {
      id: 'g', label: 'g',
      nodes: [
        { id: 'wake', kind: 'trigger', label: 'wake' },
        { id: 'join', kind: 'merge', label: 'join' },
        { id: 'a', kind: 'step', label: 'A' },
        { id: 'b', kind: 'step', label: 'B' },
        { id: 'out', kind: 'step', label: 'out' },
      ],
      edges: [e('wake', 'a'), e('wake', 'b'), e('a', 'join'), e('b', 'join'), e('join', 'out')],
    };
    expect(stepLevels(g).levels.map((l) => l.map((n) => n.id))).toEqual([['wake'], ['a', 'b'], ['join'], ['out']]);
  });

  it('a merge after a longer branch sits after its LAST input, not its first', () => {
    const g: FlowGraph = {
      id: 'g', label: 'g',
      nodes: [
        { id: 'wake', kind: 'trigger', label: 'wake' },
        { id: 'a', kind: 'step', label: 'a' },
        { id: 'a2', kind: 'step', label: 'a2' },
        { id: 'join', kind: 'merge', label: 'join' },
      ],
      edges: [e('wake', 'a'), e('a', 'a2'), e('wake', 'join'), e('a2', 'join')],
    };
    expect(stepLevels(g).levels.map((l) => l.map((n) => n.id))).toEqual([['wake'], ['a'], ['a2'], ['join']]);
  });

  it('follows error edges, and lists attachments and notes apart, after the flow', () => {
    const g: FlowGraph = {
      id: 'g', label: 'g',
      nodes: [
        { id: 'note1', kind: 'note', label: 'remember' },
        { id: 'wake', kind: 'trigger', label: 'wake' },
        { id: 'draft', kind: 'step', label: 'draft', canFail: true },
        { id: 'oops', kind: 'step', label: 'oops' },
        { id: 'llm', kind: 'attachment', label: 'llm' },
      ],
      edges: [e('wake', 'draft'), e('draft', 'oops', 'error'), e('llm', 'draft', 'model')],
    };
    const r = stepLevels(g);
    expect(r.levels.map((l) => l.map((n) => n.id))).toEqual([['wake'], ['draft'], ['oops']]);
    expect(r.aside.map((n) => n.id)).toEqual(['note1', 'llm']);
  });

  it('never drops a node: one on a cycle still appears, after everything ordered', () => {
    const g: FlowGraph = {
      id: 'g', label: 'g',
      nodes: [
        { id: 'wake', kind: 'trigger', label: 'wake' },
        { id: 'x', kind: 'step', label: 'x' },
        { id: 'y', kind: 'step', label: 'y' },
      ],
      edges: [e('wake', 'x'), e('x', 'y'), e('y', 'x')],
    };
    const r = stepLevels(g);
    const all = [...r.levels.flat(), ...r.aside].map((n) => n.id).sort();
    expect(all).toEqual(['wake', 'x', 'y']);
  });
});
