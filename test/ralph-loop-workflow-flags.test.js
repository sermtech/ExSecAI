/**
 * Persona / context / prompt flags reaching the ralph process (2026-08-06).
 *
 * startLoop assembles ralph's argv inline. Before this, nothing in that argv
 * carried a branch's persona, its context dir, or the per-branch prompt
 * template -- which is why three fields authored in workflow.json and shown in
 * the UI had no effect on any run. `workflowFlagsFor` is the pure part, split
 * out so the contract is pinned by a test rather than by reading 100 lines of
 * spawn assembly.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { workflowFlagsFor } from '../scripts/dashboard/server/lib/ralph-loop-service.js';

describe('workflowFlagsFor', () => {
  it('emits nothing for an ordinary loop', () => {
    assert.deepEqual(workflowFlagsFor({ mode: 'prd' }), []);
  });

  it('passes the persona file through as --persona', () => {
    const flags = workflowFlagsFor({ mode: 'prd', personaPath: 'C:/wf/agents/researcher.md' });
    assert.deepEqual(flags, ['--persona', 'C:/wf/agents/researcher.md']);
  });

  it('passes the context dir through as --context-dir', () => {
    const flags = workflowFlagsFor({ mode: 'prd', contextDir: 'C:/wf/branches/b1/context' });
    assert.deepEqual(flags, ['--context-dir', 'C:/wf/branches/b1/context']);
  });

  it('passes a per-branch prompt template through as --prompt', () => {
    const flags = workflowFlagsFor({ mode: 'prd', promptPath: 'C:/wf/branches/b1/PROMPT.md' });
    assert.deepEqual(flags, ['--prompt', 'C:/wf/branches/b1/PROMPT.md']);
  });

  it('emits all three together in a stable order', () => {
    const flags = workflowFlagsFor({
      mode: 'prd',
      promptPath: 'P.md',
      personaPath: 'A.md',
      contextDir: 'C',
    });
    assert.deepEqual(flags, ['--prompt', 'P.md', '--persona', 'A.md', '--context-dir', 'C']);
  });

  it('ignores empty strings rather than emitting a flag with no value', () => {
    // A flag whose value is '' would make ralph's parser swallow the NEXT flag
    // as its value (it takes any arg not starting with --).
    assert.deepEqual(workflowFlagsFor({ mode: 'prd', personaPath: '', contextDir: '', promptPath: '' }), []);
  });
});
