import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { RalphLoopService, RalphLoopError, loopEndStatus } from '../scripts/dashboard/server/lib/ralph-loop-service.js';
import { FileService } from '../scripts/dashboard/server/lib/file-service.js';

/**
 * Helper: create a temporary workspace with CONFIG/ralph-loops directory.
 * Returns { root, configDir, projectRoot, cleanup }.
 */
function createTempWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-loop-svc-test-'));
  const configDir = path.join(root, 'CONFIG');
  const loopsDir = path.join(configDir, 'ralph-loops');
  fs.mkdirSync(loopsDir, { recursive: true });

  return {
    root,
    configDir,
    loopsDir,
    projectRoot: root,
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

/**
 * Helper: write a loop directly into the workspace (pointer + full config + PRD).
 */
function writeLoop(ws, id, opts = {}) {
  const directory = opts.directory || path.join(ws.root, 'RALPH', id);
  fs.mkdirSync(directory, { recursive: true });

  const config = {
    id,
    name: opts.name || 'Test Loop ' + id,
    directory,
    agent: opts.agent || 'pi',
    maxIterations: opts.maxIterations || 10,
    timeout: 1800000,
    delay: 2000,
    status: opts.status || 'idle',
    createdAt: opts.createdAt || new Date().toISOString(),
    lastRunAt: null,
    pid: null,
    prdFile: opts.prdFile || 'test-loop-prd.md',
    progressFile: opts.progressFile || 'progress.md',
  };

  // Write full config to project directory
  fs.writeFileSync(
    path.join(directory, 'ralph-loop.json'),
    JSON.stringify(config, null, 2),
    'utf8'
  );

  // Write thin pointer
  fs.writeFileSync(
    path.join(ws.loopsDir, `${id}.json`),
    JSON.stringify({ id, directory }, null, 2),
    'utf8'
  );

  // Write PRD file
  const prdContent = opts.prdContent || '# PRD: Test\n\n## Overview\nTest project.\n\n### US-001: First story\n- [x] Task A\n- [ ] Task B\n';
  fs.writeFileSync(path.join(directory, config.prdFile), prdContent, 'utf8');

  // Write progress file if requested
  if (opts.progressContent) {
    fs.writeFileSync(path.join(directory, config.progressFile), opts.progressContent, 'utf8');
  }

  return { config, directory };
}

// parsePrd / countStories tests live in test/prd-parser.test.js

// ---------------------------------------------------------------------------
// RalphLoopService tests
// ---------------------------------------------------------------------------

describe('RalphLoopService', () => {
  let ws;
  let svc;

  beforeEach(() => {
    ws = createTempWorkspace();
    svc = new RalphLoopService(ws.configDir, ws.projectRoot);
  });

  afterEach(() => {
    ws.cleanup();
  });

  // --- Constructor ---

  describe('constructor', () => {
    it('throws if configDir is missing', () => {
      assert.throws(() => new RalphLoopService(null, '/tmp'), /configDir is required/);
    });

    it('throws if projectRoot is missing', () => {
      assert.throws(() => new RalphLoopService('/tmp', null), /projectRoot is required/);
    });

    it('creates the ralph-loops directory', () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-ctor-'));
      const cfgDir = path.join(tmpRoot, 'CONFIG');
      fs.mkdirSync(cfgDir, { recursive: true });
      // Do NOT create ralph-loops subdir -- constructor should create it
      new RalphLoopService(cfgDir, tmpRoot);
      assert.ok(fs.existsSync(path.join(cfgDir, 'ralph-loops')));
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    });
  });

  // --- listLoops ---

  describe('listLoops', () => {
    it('returns empty array when no loops exist', () => {
      const loops = svc.listLoops();
      assert.ok(Array.isArray(loops));
      assert.equal(loops.length, 0);
    });

    it('returns loops sorted by createdAt descending', () => {
      writeLoop(ws, 'loop-old', { createdAt: '2026-01-01T00:00:00.000Z' });
      writeLoop(ws, 'loop-new', { createdAt: '2026-02-01T00:00:00.000Z' });

      const loops = svc.listLoops();
      assert.equal(loops.length, 2);
      assert.equal(loops[0].id, 'loop-new');
      assert.equal(loops[1].id, 'loop-old');
    });

    it('enriches loops with story counts', () => {
      writeLoop(ws, 'loop-stories', {
        prdContent: '### US-001: Done\n- [x] A\n\n### US-002: Not done\n- [ ] B\n',
      });

      const loops = svc.listLoops();
      assert.equal(loops.length, 1);
      assert.equal(loops[0].storiesTotal, 2);
      assert.equal(loops[0].storiesDone, 1);
    });
  });

  // --- getLoop ---

  describe('getLoop', () => {
    it('returns loop with progress and output', () => {
      writeLoop(ws, 'detail-loop', { progressContent: '## Progress\nStep 1 done.' });

      // Write a log file
      const loopDir = path.join(ws.root, 'RALPH', 'detail-loop');
      fs.writeFileSync(path.join(loopDir, 'ralph-loop.log'), 'line1\nline2\nline3\n', 'utf8');

      const loop = svc.getLoop('detail-loop');
      assert.equal(loop.id, 'detail-loop');
      assert.ok(loop.progress.includes('Step 1 done'));
      assert.ok(Array.isArray(loop.output));
      assert.ok(loop.output.length > 0);
    });

    it('throws RalphLoopError 404 for nonexistent loop', () => {
      try {
        svc.getLoop('does-not-exist');
        assert.fail('Expected RalphLoopError');
      } catch (err) {
        assert.ok(err instanceof RalphLoopError);
        assert.equal(err.status, 404);
      }
    });
  });

  // --- createLoop ---

  describe('createLoop', () => {
    it('creates a loop and returns config', () => {
      const directory = path.join(ws.root, 'RALPH', 'new-loop');
      const config = svc.createLoop({
        name: 'My New Loop',
        directory,
        prdContent: '# PRD: New\n\n### US-001: Setup\n- [ ] Init\n',
      });

      assert.ok(config.id);
      assert.equal(config.name, 'My New Loop');
      assert.equal(config.directory, directory);
      assert.equal(config.agent, 'pi');
      assert.equal(config.status, 'idle');

      // Verify files exist
      assert.ok(fs.existsSync(path.join(directory, 'ralph-loop.json')));
      assert.ok(fs.existsSync(path.join(directory, config.prdFile)));

      // Verify pointer exists
      assert.ok(fs.existsSync(path.join(ws.loopsDir, `${config.id}.json`)));
    });

    it('creates directory if it does not exist', () => {
      const directory = path.join(ws.root, 'RALPH', 'auto-created');
      assert.ok(!fs.existsSync(directory));

      svc.createLoop({
        name: 'Auto Dir',
        directory,
        prdContent: '# PRD\n',
      });

      assert.ok(fs.existsSync(directory));
    });

    it('throws RalphLoopError 400 when name is missing', () => {
      try {
        svc.createLoop({ directory: '/tmp/x', prdContent: 'content' });
        assert.fail('Expected RalphLoopError');
      } catch (err) {
        assert.ok(err instanceof RalphLoopError);
        assert.equal(err.status, 400);
      }
    });

    it('throws RalphLoopError 400 when directory is missing', () => {
      try {
        svc.createLoop({ name: 'X', prdContent: 'content' });
        assert.fail('Expected RalphLoopError');
      } catch (err) {
        assert.ok(err instanceof RalphLoopError);
        assert.equal(err.status, 400);
      }
    });

    it('throws RalphLoopError 400 when prdContent is missing', () => {
      try {
        svc.createLoop({ name: 'X', directory: '/tmp/x' });
        assert.fail('Expected RalphLoopError');
      } catch (err) {
        assert.ok(err instanceof RalphLoopError);
        assert.equal(err.status, 400);
      }
    });

    it('uses custom agent and maxIterations', () => {
      const directory = path.join(ws.root, 'RALPH', 'custom-loop');
      const config = svc.createLoop({
        name: 'Custom',
        directory,
        agent: 'claude',
        maxIterations: 25,
        prdContent: '# PRD\n',
      });

      assert.equal(config.agent, 'claude');
      assert.equal(config.maxIterations, 25);
    });

    it('creates a goal-mode loop with goal.md and mode goal', () => {
      const directory = path.join(ws.root, 'RALPH', 'goal-loop');
      const config = svc.createLoop({
        name: 'Reach Inbox Zero',
        directory,
        mode: 'goal',
        judge: true,
        goalContent: '## Goal\nReach inbox zero.\n\n## Success Criteria\n- triage rules exist\n',
      });

      assert.equal(config.mode, 'goal');
      assert.equal(config.goalFile, 'goal.md');
      assert.equal(config.judge, true);
      assert.equal(config.status, 'idle');
      assert.ok(fs.existsSync(path.join(directory, 'goal.md')));
      assert.ok(fs.existsSync(path.join(directory, 'ralph-loop.json')));
      assert.ok(fs.existsSync(path.join(ws.loopsDir, `${config.id}.json`)));
    });

    it('rejects goal-mode content missing Success Criteria', () => {
      const directory = path.join(ws.root, 'RALPH', 'goal-bad');
      try {
        svc.createLoop({
          name: 'Bad Goal',
          directory,
          mode: 'goal',
          goalContent: '## Goal\nDo the thing.\n',
        });
        assert.fail('Expected RalphLoopError');
      } catch (err) {
        assert.ok(err instanceof RalphLoopError);
        assert.equal(err.status, 400);
      }
    });
  });

  // --- updateLoop ---

  describe('updateLoop', () => {
    it('updates editable fields', () => {
      writeLoop(ws, 'update-me');
      const updated = svc.updateLoop('update-me', { name: 'Updated Name', maxIterations: 20 });
      assert.equal(updated.name, 'Updated Name');
      assert.equal(updated.maxIterations, 20);
    });

    it('persists changes to disk', () => {
      writeLoop(ws, 'persist-me');
      svc.updateLoop('persist-me', { agent: 'claude' });

      // Read back from disk
      const raw = fs.readFileSync(
        path.join(ws.root, 'RALPH', 'persist-me', 'ralph-loop.json'),
        'utf8'
      );
      const saved = JSON.parse(raw);
      assert.equal(saved.agent, 'claude');
    });

    it('throws RalphLoopError 404 for nonexistent loop', () => {
      try {
        svc.updateLoop('ghost', { name: 'X' });
        assert.fail('Expected RalphLoopError');
      } catch (err) {
        assert.ok(err instanceof RalphLoopError);
        assert.equal(err.status, 404);
      }
    });

    it('ignores non-editable fields', () => {
      writeLoop(ws, 'no-hack');
      const updated = svc.updateLoop('no-hack', { status: 'running', pid: 12345 });
      // status and pid are not in editableFields, so they should not change
      assert.equal(updated.status, 'idle');
      assert.equal(updated.pid, null);
    });
  });

  // --- deleteLoop ---

  describe('deleteLoop', () => {
    it('removes pointer and config files, preserves PRD', () => {
      const { directory } = writeLoop(ws, 'delete-me');
      const result = svc.deleteLoop('delete-me');
      assert.deepEqual(result, { ok: true });

      // Pointer removed
      assert.ok(!fs.existsSync(path.join(ws.loopsDir, 'delete-me.json')));

      // Config removed from project dir
      assert.ok(!fs.existsSync(path.join(directory, 'ralph-loop.json')));

      // PRD file preserved
      assert.ok(fs.existsSync(path.join(directory, 'test-loop-prd.md')));
    });

    it('throws RalphLoopError 404 for nonexistent loop', () => {
      try {
        svc.deleteLoop('ghost');
        assert.fail('Expected RalphLoopError');
      } catch (err) {
        assert.ok(err instanceof RalphLoopError);
        assert.equal(err.status, 404);
      }
    });
  });

  // --- getPrd ---

  describe('getPrd', () => {
    it('returns parsed PRD with stories', () => {
      writeLoop(ws, 'prd-loop', {
        prdContent: '### US-001: Story\n- [x] Done\n- [ ] Not done\n',
      });

      const result = svc.getPrd('prd-loop');
      assert.ok(result.content.includes('US-001'));
      assert.equal(result.stories.length, 1);
      assert.equal(result.stories[0].id, 'US-001');
    });

    it('returns empty content and stories for missing PRD file', () => {
      writeLoop(ws, 'no-prd-loop');
      // Delete the PRD file
      const loopDir = path.join(ws.root, 'RALPH', 'no-prd-loop');
      const prdFile = path.join(loopDir, 'test-loop-prd.md');
      if (fs.existsSync(prdFile)) fs.unlinkSync(prdFile);

      const result = svc.getPrd('no-prd-loop');
      assert.equal(result.content, '');
      assert.deepEqual(result.stories, []);
    });

    it('throws RalphLoopError 404 for nonexistent loop', () => {
      try {
        svc.getPrd('ghost');
        assert.fail('Expected RalphLoopError');
      } catch (err) {
        assert.ok(err instanceof RalphLoopError);
        assert.equal(err.status, 404);
      }
    });
  });

  // --- updatePrd ---

  describe('updatePrd', () => {
    it('writes new PRD content and returns parsed stories', () => {
      writeLoop(ws, 'update-prd-loop');
      const newContent = '### US-010: New story\n- [ ] Task\n';
      const result = svc.updatePrd('update-prd-loop', newContent);

      assert.equal(result.ok, true);
      assert.equal(result.stories.length, 1);
      assert.equal(result.stories[0].id, 'US-010');

      // Verify file on disk
      const loopDir = path.join(ws.root, 'RALPH', 'update-prd-loop');
      const saved = fs.readFileSync(path.join(loopDir, 'test-loop-prd.md'), 'utf8');
      assert.ok(saved.includes('US-010'));
    });

    it('throws RalphLoopError 400 when content is undefined', () => {
      writeLoop(ws, 'no-content-loop');
      try {
        svc.updatePrd('no-content-loop', undefined);
        assert.fail('Expected RalphLoopError');
      } catch (err) {
        assert.ok(err instanceof RalphLoopError);
        assert.equal(err.status, 400);
      }
    });

    it('throws RalphLoopError 404 for nonexistent loop', () => {
      try {
        svc.updatePrd('ghost', 'content');
        assert.fail('Expected RalphLoopError');
      } catch (err) {
        assert.ok(err instanceof RalphLoopError);
        assert.equal(err.status, 404);
      }
    });
  });

  // --- getProgress ---

  describe('getProgress', () => {
    it('returns progress content', () => {
      writeLoop(ws, 'prog-loop', { progressContent: '## Iteration 3\nAll green.' });
      const result = svc.getProgress('prog-loop');
      assert.ok(result.content.includes('All green'));
    });

    it('returns empty string when progress file does not exist', () => {
      writeLoop(ws, 'no-prog-loop');
      const result = svc.getProgress('no-prog-loop');
      assert.equal(result.content, '');
    });

    it('throws RalphLoopError 404 for nonexistent loop', () => {
      try {
        svc.getProgress('ghost');
        assert.fail('Expected RalphLoopError');
      } catch (err) {
        assert.ok(err instanceof RalphLoopError);
        assert.equal(err.status, 404);
      }
    });
  });

  // --- getOutput ---

  describe('getOutput', () => {
    it('returns last 200 lines of log', () => {
      writeLoop(ws, 'output-loop');
      const loopDir = path.join(ws.root, 'RALPH', 'output-loop');
      const lines = Array.from({ length: 250 }, (_, i) => `line ${i + 1}`);
      fs.writeFileSync(path.join(loopDir, 'ralph-loop.log'), lines.join('\n'), 'utf8');

      const result = svc.getOutput('output-loop');
      assert.equal(result.lines.length, 200);
      assert.ok(result.lines[0].includes('line 51'));
    });

    it('returns empty lines when no log exists', () => {
      writeLoop(ws, 'no-log-loop');
      const result = svc.getOutput('no-log-loop');
      assert.deepEqual(result.lines, []);
    });

    it('throws RalphLoopError 404 for nonexistent loop', () => {
      try {
        svc.getOutput('ghost');
        assert.fail('Expected RalphLoopError');
      } catch (err) {
        assert.ok(err instanceof RalphLoopError);
        assert.equal(err.status, 404);
      }
    });
  });

  // --- getLoopFileService ---

  describe('getLoopFileService', () => {
    it('returns a FileService scoped to loop directory', () => {
      const { directory } = writeLoop(ws, 'fs-loop');
      const fileSvc = svc.getLoopFileService('fs-loop');

      assert.ok(fileSvc instanceof FileService);
      assert.equal(fileSvc.projectRoot, path.resolve(directory));
    });

    it('throws RalphLoopError 404 for nonexistent loop', () => {
      try {
        svc.getLoopFileService('ghost');
        assert.fail('Expected RalphLoopError');
      } catch (err) {
        assert.ok(err instanceof RalphLoopError);
        assert.equal(err.status, 404);
      }
    });
  });

  // --- getGoalState ---

  describe('getGoalState', () => {
    it('parses an existing goal-state.json', () => {
      const { directory } = writeLoop(ws, 'goal-loop');
      fs.writeFileSync(
        path.join(directory, 'goal-state.json'),
        JSON.stringify({ bestScore: 42, iterations: 3, noImprovement: 1, history: [{ iteration: 1, done: false }] }),
        'utf8'
      );
      const state = svc.getGoalState('goal-loop');
      assert.equal(state.bestScore, 42);
      assert.equal(state.iterations, 3);
      assert.equal(state.history.length, 1);
    });

    it('returns empty state when goal-state.json is missing (mirrors getEvolveState)', () => {
      writeLoop(ws, 'goal-empty');
      const state = svc.getGoalState('goal-empty');
      assert.deepEqual(state, { bestScore: null, iterations: 0, history: [] });
    });

    it('throws RalphLoopError 404 for nonexistent loop', () => {
      try {
        svc.getGoalState('ghost');
        assert.fail('Expected RalphLoopError');
      } catch (err) {
        assert.ok(err instanceof RalphLoopError);
        assert.equal(err.status, 404);
      }
    });
  });

  // --- RalphLoopError ---

  describe('RalphLoopError', () => {
    it('has correct name and status properties', () => {
      const err = new RalphLoopError('not found', 404);
      assert.equal(err.name, 'RalphLoopError');
      assert.equal(err.message, 'not found');
      assert.equal(err.status, 404);
      assert.ok(err instanceof Error);
    });

    it('defaults to status 500', () => {
      const err = new RalphLoopError('server error');
      assert.equal(err.status, 500);
    });
  });
});

describe('loopEndStatus -- how a loop child exit is recorded and reported', () => {
  it('exit 0 is complete, any other exit is failed', () => {
    assert.equal(loopEndStatus(0, 'running'), 'complete');
    assert.equal(loopEndStatus(1, 'running'), 'failed');
    assert.equal(loopEndStatus(null, 'running'), 'failed');
  });
  it('a loop the owner STOPPED (saved idle by stopLoop, maybe from another instance) stays stopped, not failed', () => {
    assert.equal(loopEndStatus(1, 'idle'), 'stopped');
    assert.equal(loopEndStatus(null, 'idle'), 'stopped');
  });
});
