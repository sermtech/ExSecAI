import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function createTempDir() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-gen-test-'));
  return { root, cleanup() { fs.rmSync(root, { recursive: true, force: true }); } };
}

function writeBrief(dir, content) {
  const briefPath = path.join(dir, 'project-brief.md');
  fs.writeFileSync(briefPath, content, 'utf8');
  return briefPath;
}

// ---------------------------------------------------------------------------
// detectCycle
// ---------------------------------------------------------------------------

describe('detectCycle', () => {
  // Import after module is ready
  let detectCycle;
  beforeEach(async () => {
    const mod = await import('../scripts/supervisor/workflow-generator.js');
    detectCycle = mod.detectCycle;
  });

  it('does not throw for a linear chain', () => {
    const phases = [
      { id: 'phase-1', dependsOn: [] },
      { id: 'phase-2', dependsOn: ['phase-1'] },
      { id: 'phase-3', dependsOn: ['phase-2'] },
    ];
    assert.doesNotThrow(() => detectCycle(phases));
  });

  it('does not throw for a diamond DAG', () => {
    const phases = [
      { id: 'phase-1', dependsOn: [] },
      { id: 'phase-2', dependsOn: ['phase-1'] },
      { id: 'phase-3', dependsOn: ['phase-1'] },
      { id: 'phase-4', dependsOn: ['phase-2', 'phase-3'] },
    ];
    assert.doesNotThrow(() => detectCycle(phases));
  });

  it('throws for a simple cycle', () => {
    const phases = [
      { id: 'phase-1', dependsOn: ['phase-2'] },
      { id: 'phase-2', dependsOn: ['phase-1'] },
    ];
    assert.throws(() => detectCycle(phases), /Cycle detected/);
  });

  it('throws for a 3-node cycle', () => {
    const phases = [
      { id: 'phase-1', dependsOn: ['phase-3'] },
      { id: 'phase-2', dependsOn: ['phase-1'] },
      { id: 'phase-3', dependsOn: ['phase-2'] },
    ];
    assert.throws(() => detectCycle(phases), /Cycle detected/);
  });

  it('does not throw for disconnected phases', () => {
    const phases = [
      { id: 'phase-1', dependsOn: [] },
      { id: 'phase-2', dependsOn: [] },
      { id: 'phase-3', dependsOn: [] },
    ];
    assert.doesNotThrow(() => detectCycle(phases));
  });
});

// ---------------------------------------------------------------------------
// parseProjectBrief -- (after: N, M) syntax
// ---------------------------------------------------------------------------

describe('parseProjectBrief', () => {
  let parseProjectBrief;
  let tmp;

  beforeEach(async () => {
    const mod = await import('../scripts/supervisor/workflow-generator.js');
    parseProjectBrief = mod.parseProjectBrief;
    tmp = createTempDir();
  });

  afterEach(() => tmp.cleanup());

  it('parses phases without (after:) as having null afterPhaseNums', () => {
    const briefPath = writeBrief(tmp.root, [
      '# Project: Test',
      '## Phases',
      '### Phase 1: Discovery',
      '#### Branches',
      '- **Branch A**: do stuff',
      '### Phase 2: Analysis',
      '#### Branches',
      '- **Branch B**: do more',
    ].join('\n'));

    const brief = parseProjectBrief(briefPath);
    assert.equal(brief.phases.length, 2);
    assert.equal(brief.phases[0].afterPhaseNums, null);
    assert.equal(brief.phases[1].afterPhaseNums, null);
  });

  it('parses (after: 1) single dependency', () => {
    const briefPath = writeBrief(tmp.root, [
      '# Project: Test',
      '## Phases',
      '### Phase 1: Root',
      '#### Branches',
      '- **Branch A**: work',
      '### Phase 2: Child (after: 1)',
      '#### Branches',
      '- **Branch B**: work',
    ].join('\n'));

    const brief = parseProjectBrief(briefPath);
    assert.deepEqual(brief.phases[1].afterPhaseNums, [1]);
  });

  it('parses (after: 2, 3) multiple dependencies', () => {
    const briefPath = writeBrief(tmp.root, [
      '# Project: Test',
      '## Phases',
      '### Phase 1: Root',
      '#### Branches',
      '- **A**: x',
      '### Phase 2: Track A (after: 1)',
      '#### Branches',
      '- **B**: x',
      '### Phase 3: Track B (after: 1)',
      '#### Branches',
      '- **C**: x',
      '### Phase 4: Merge (after: 2, 3)',
      '#### Branches',
      '- **D**: x',
    ].join('\n'));

    const brief = parseProjectBrief(briefPath);
    assert.deepEqual(brief.phases[3].afterPhaseNums, [2, 3]);
  });

  it('strips (after:) from phase name', () => {
    const briefPath = writeBrief(tmp.root, [
      '# Project: Test',
      '## Phases',
      '### Phase 1: Root',
      '#### Branches',
      '- **A**: x',
      '### Phase 2: Merge Phase (after: 1)',
      '#### Branches',
      '- **B**: x',
    ].join('\n'));

    const brief = parseProjectBrief(briefPath);
    assert.equal(brief.phases[1].name, 'Merge Phase');
  });

  it('ignores invalid (after:) numbers gracefully', () => {
    const briefPath = writeBrief(tmp.root, [
      '# Project: Test',
      '## Phases',
      '### Phase 1: Root (after: abc)',
      '#### Branches',
      '- **A**: x',
    ].join('\n'));

    const brief = parseProjectBrief(briefPath);
    // 'abc' does not match the regex, so afterPhaseNums should be null
    assert.equal(brief.phases[0].afterPhaseNums, null);
  });
});

// ---------------------------------------------------------------------------
// generateWorkflow -- dependency resolution
// ---------------------------------------------------------------------------

describe('generateWorkflow -- dependencies', () => {
  let generateWorkflow;
  let tmp;

  beforeEach(async () => {
    const mod = await import('../scripts/supervisor/workflow-generator.js');
    generateWorkflow = mod.generateWorkflow;
    tmp = createTempDir();
  });

  afterEach(() => tmp.cleanup());

  it('produces linear dependsOn when no afterPhaseNums', () => {
    const brief = {
      name: 'Linear Test',
      phases: [
        { name: 'Phase 1', branches: [{ name: 'B1', description: 'x' }], gate: null, afterPhaseNums: null },
        { name: 'Phase 2', branches: [{ name: 'B2', description: 'x' }], gate: null, afterPhaseNums: null },
        { name: 'Phase 3', branches: [{ name: 'B3', description: 'x' }], gate: null, afterPhaseNums: null },
      ],
      agents: [],
      skills: [],
    };

    const wf = generateWorkflow(brief, path.join(tmp.root, 'out'));
    assert.deepEqual(wf.phases[0].dependsOn, []);
    assert.deepEqual(wf.phases[1].dependsOn, ['phase-1']);
    assert.deepEqual(wf.phases[2].dependsOn, ['phase-2']);
  });

  it('produces correct dependsOn from afterPhaseNums', () => {
    const brief = {
      name: 'Diamond Test',
      phases: [
        { name: 'Root', branches: [{ name: 'B1', description: 'x' }], gate: null, afterPhaseNums: null },
        { name: 'Track A', branches: [{ name: 'B2', description: 'x' }], gate: null, afterPhaseNums: [1] },
        { name: 'Track B', branches: [{ name: 'B3', description: 'x' }], gate: null, afterPhaseNums: [1] },
        { name: 'Merge', branches: [{ name: 'B4', description: 'x' }], gate: null, afterPhaseNums: [2, 3] },
      ],
      agents: [],
      skills: [],
    };

    const wf = generateWorkflow(brief, path.join(tmp.root, 'out'));
    assert.deepEqual(wf.phases[0].dependsOn, []);
    assert.deepEqual(wf.phases[1].dependsOn, ['phase-1']);
    assert.deepEqual(wf.phases[2].dependsOn, ['phase-1']);
    assert.deepEqual(wf.phases[3].dependsOn, ['phase-2', 'phase-3']);
  });

  it('throws on cycle in afterPhaseNums', () => {
    const brief = {
      name: 'Cycle Test',
      phases: [
        { name: 'A', branches: [{ name: 'B1', description: 'x' }], gate: null, afterPhaseNums: [2] },
        { name: 'B', branches: [{ name: 'B2', description: 'x' }], gate: null, afterPhaseNums: [1] },
      ],
      agents: [],
      skills: [],
    };

    assert.throws(
      () => generateWorkflow(brief, path.join(tmp.root, 'out')),
      /Cycle detected/,
    );
  });

  it('throws on reference to non-existent phase', () => {
    const brief = {
      name: 'Bad Ref Test',
      phases: [
        { name: 'A', branches: [{ name: 'B1', description: 'x' }], gate: null, afterPhaseNums: [5] },
      ],
      agents: [],
      skills: [],
    };

    assert.throws(
      () => generateWorkflow(brief, path.join(tmp.root, 'out')),
      /non-existent phase/i,
    );
  });

  // Gate layer (a): the mechanical output check. A generated gate that had no
  // verify command let an empty branch cost ~25 minutes and three restart cycles
  // before the model judge (which never opens the deliverable) could even try.
  it('emits a verify.cmd on every gate, naming that phase\'s branch dirs', () => {
    const brief = {
      name: 'Verify Test',
      phases: [
        {
          name: 'Build', afterPhaseNums: null,
          branches: [{ name: 'Engine', description: 'x' }, { name: 'City', description: 'y' }],
          gate: { name: 'g', criteria: ['it works'], evaluator: null, actionOnFail: 'retry_branch', maxRetries: 2, synthesis: null },
        },
      ],
      agents: [],
      skills: [],
    };

    const outDir = path.join(tmp.root, 'out');
    const wf = generateWorkflow(brief, outDir);

    const cmd = wf.phases[0].gate.verify.cmd;
    assert.match(cmd, /check-branch-output\.js/);
    // BOTH branch dirs (ids are phase-letter: branch-1a, branch-1b), so a
    // half-empty phase fails.
    const dirs = wf.phases[0].branches.map(b => b.id);
    assert.equal(dirs.length, 2);
    for (const id of dirs) assert.match(cmd, new RegExp(`branches/${id}(\\s|$)`));
    assert.match(cmd, /--min-bytes \d+/);
  });

  it('copies the verifier script into the workflow folder so verify.cmd resolves', () => {
    const brief = {
      name: 'Script Copy Test',
      phases: [{
        name: 'P', afterPhaseNums: null,
        branches: [{ name: 'B', description: 'x' }],
        gate: { name: 'g', criteria: ['c'], evaluator: null, actionOnFail: 'retry_branch', maxRetries: 2, synthesis: null },
      }],
      agents: [],
      skills: [],
    };

    const outDir = path.join(tmp.root, 'out');
    generateWorkflow(brief, outDir);

    const scriptPath = path.join(outDir, 'check-branch-output.js');
    assert.ok(fs.existsSync(scriptPath), 'check-branch-output.js was not written next to workflow.json');
    // It must be the real verifier, not an empty stub.
    assert.match(fs.readFileSync(scriptPath, 'utf8'), /gate layer \(a\)/i);
  });

  it('leaves a phase with no gate without a verify command', () => {
    const brief = {
      name: 'No Gate Test',
      phases: [{ name: 'P', branches: [{ name: 'B', description: 'x' }], gate: null, afterPhaseNums: null }],
      agents: [],
      skills: [],
    };

    const wf = generateWorkflow(brief, path.join(tmp.root, 'out'));
    assert.equal(wf.phases[0].gate, null);
  });
});
