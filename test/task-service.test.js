import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { TaskService, TaskError } from '../scripts/dashboard/server/lib/task-service.js';

/**
 * Helper: create a temporary workspace with TASKS and CONFIG directories.
 * Returns { root, tasksDir, configDir, cleanup }.
 */
function createTempWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'task-service-test-'));
  const tasksDir = path.join(root, 'TASKS');
  const configDir = path.join(root, 'CONFIG');
  const memoryDir = path.join(root, 'MEMORY');
  fs.mkdirSync(tasksDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(memoryDir, { recursive: true });

  // Write a minimal projects config so scanTasks discovers project subdirectories
  fs.writeFileSync(
    path.join(configDir, 'projects-config.json'),
    JSON.stringify({ General: { enabled: true, order: 0 }, Work: { enabled: true, order: 1 } })
  );

  return {
    root,
    tasksDir,
    configDir,
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

/**
 * Helper: write a task file with standard frontmatter.
 */
function writeTask(tasksDir, name, opts = {}) {
  const status = opts.status || 'Pending';
  const priority = opts.priority || 'Medium';
  const body = opts.body || 'Do the thing.';
  const content = `# Task: ${name}\nStatus: ${status}\nPriority: ${priority}\n\n${body}\n`;

  // If name includes a slash, create in subdirectory
  const slashIdx = name.indexOf('/');
  let filePath;
  if (slashIdx !== -1) {
    const project = name.substring(0, slashIdx);
    const fileName = name.substring(slashIdx + 1);
    const dir = path.join(tasksDir, project);
    fs.mkdirSync(dir, { recursive: true });
    filePath = path.join(dir, fileName);
  } else {
    filePath = path.join(tasksDir, name);
  }

  fs.writeFileSync(filePath, content, 'utf8');
  return { filePath, content };
}

describe('TaskService', () => {
  let ws;
  let svc;

  beforeEach(() => {
    ws = createTempWorkspace();
    svc = new TaskService(ws.tasksDir, ws.configDir);
  });

  afterEach(() => {
    ws.cleanup();
  });

  // --- Constructor ---

  describe('constructor', () => {
    it('throws if tasksDir is missing', () => {
      assert.throws(() => new TaskService(null, '/tmp'), /tasksDir is required/);
    });

    it('throws if configDir is missing', () => {
      assert.throws(() => new TaskService('/tmp', null), /configDir is required/);
    });
  });

  // --- listTasks ---

  describe('listTasks', () => {
    it('returns an empty array when no tasks exist', () => {
      const tasks = svc.listTasks();
      assert.ok(Array.isArray(tasks));
      assert.equal(tasks.length, 0);
    });

    it('returns tasks from the top-level directory', () => {
      writeTask(ws.tasksDir, 'hello.md');
      const tasks = svc.listTasks();
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0].name, 'hello.md');
      assert.equal(tasks[0].project, 'General');
    });

    it('returns tasks from project subdirectories', () => {
      writeTask(ws.tasksDir, 'Work/report.md');
      const tasks = svc.listTasks();
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0].name, 'Work/report.md');
      assert.equal(tasks[0].project, 'Work');
    });

    it('filters by project when specified', () => {
      writeTask(ws.tasksDir, 'hello.md');
      writeTask(ws.tasksDir, 'Work/report.md');
      const workTasks = svc.listTasks('Work');
      assert.equal(workTasks.length, 1);
      assert.equal(workTasks[0].project, 'Work');
    });
  });

  // --- getTask ---

  describe('getTask', () => {
    it('returns parsed task object for existing task', () => {
      writeTask(ws.tasksDir, 'hello.md', { status: 'Completed', priority: 'High' });
      const task = svc.getTask('hello.md');
      assert.ok(task);
      assert.equal(task.name, 'hello.md');
      assert.equal(task.status, 'Completed');
      assert.equal(task.priority, 'High');
      assert.equal(task.project, 'General');
      assert.ok(task.content); // parseFullTask includes content
    });

    it('returns parsed task for project-scoped name', () => {
      writeTask(ws.tasksDir, 'Work/report.md');
      const task = svc.getTask('Work/report.md');
      assert.ok(task);
      assert.equal(task.name, 'Work/report.md');
      assert.equal(task.project, 'Work');
    });

    it('returns null for nonexistent task', () => {
      const task = svc.getTask('does-not-exist.md');
      assert.equal(task, null);
    });
  });

  // --- createTask ---

  describe('createTask', () => {
    it('creates a task file and returns the task object', () => {
      const content = '# Task: new-task\nStatus: Pending\nPriority: Low\n\nDetails.\n';
      const task = svc.createTask('new-task', content);
      assert.ok(task);
      assert.equal(task.name, 'new-task.md');
      assert.equal(task.project, 'General');
      assert.equal(task.status, 'Pending');

      // Verify file exists on disk
      const filePath = path.join(ws.tasksDir, 'new-task.md');
      assert.ok(fs.existsSync(filePath));
    });

    it('creates task in project subdirectory', () => {
      const content = '# Task: proj-task\nStatus: Pending\nPriority: Medium\n\nBody.\n';
      const task = svc.createTask('proj-task', content, 'Work');
      assert.equal(task.name, 'Work/proj-task.md');
      assert.equal(task.project, 'Work');

      const filePath = path.join(ws.tasksDir, 'Work', 'proj-task.md');
      assert.ok(fs.existsSync(filePath));
    });

    it('appends .md extension if missing', () => {
      const content = '# Task: no-ext\nStatus: Pending\n\nBody.\n';
      const task = svc.createTask('no-ext', content);
      assert.equal(task.name, 'no-ext.md');
      assert.ok(fs.existsSync(path.join(ws.tasksDir, 'no-ext.md')));
    });

    it('throws TaskError 409 for duplicate task', () => {
      const content = '# Task: dup\nStatus: Pending\n\nBody.\n';
      svc.createTask('dup', content);
      try {
        svc.createTask('dup', content);
        assert.fail('Expected TaskError');
      } catch (err) {
        assert.ok(err instanceof TaskError);
        assert.equal(err.status, 409);
        assert.match(err.message, /already exists/);
      }
    });

    it('throws TaskError 400 when name is missing', () => {
      try {
        svc.createTask(null, 'content');
        assert.fail('Expected TaskError');
      } catch (err) {
        assert.ok(err instanceof TaskError);
        assert.equal(err.status, 400);
      }
    });

    it('throws TaskError 400 when content is missing', () => {
      try {
        svc.createTask('task', null);
        assert.fail('Expected TaskError');
      } catch (err) {
        assert.ok(err instanceof TaskError);
        assert.equal(err.status, 400);
      }
    });
  });

  // --- updateTask ---

  describe('updateTask', () => {
    it('updates individual fields', () => {
      writeTask(ws.tasksDir, 'edit-me.md', { status: 'Pending', priority: 'Low' });
      const updated = svc.updateTask('edit-me.md', { status: 'Completed', priority: 'High' });
      assert.equal(updated.status, 'Completed');
      assert.equal(updated.priority, 'High');
    });

    it('replaces full content when content field is provided', () => {
      writeTask(ws.tasksDir, 'replace-me.md');
      const newContent = '# Task: replace-me\nStatus: Failed\nPriority: Critical\n\nNew body.\n';
      const updated = svc.updateTask('replace-me.md', { content: newContent });
      assert.equal(updated.status, 'Failed');
      assert.ok(updated.content.includes('New body.'));
    });

    it('throws TaskError 404 for nonexistent task', () => {
      try {
        svc.updateTask('ghost.md', { status: 'Completed' });
        assert.fail('Expected TaskError');
      } catch (err) {
        assert.ok(err instanceof TaskError);
        assert.equal(err.status, 404);
      }
    });

    it('preserves project info in returned task', () => {
      writeTask(ws.tasksDir, 'Work/proj-task.md');
      const updated = svc.updateTask('Work/proj-task.md', { status: 'Completed' });
      assert.equal(updated.project, 'Work');
      assert.equal(updated.name, 'Work/proj-task.md');
    });
  });

  // --- archiveTask ---

  describe('archiveTask', () => {
    it('renames task file to .archived', () => {
      const { filePath } = writeTask(ws.tasksDir, 'archive-me.md');
      const result = svc.archiveTask('archive-me.md');
      assert.deepEqual(result, { ok: true });
      assert.ok(!fs.existsSync(filePath));
      assert.ok(fs.existsSync(filePath + '.archived'));
    });

    it('archives output directory if it exists', () => {
      writeTask(ws.tasksDir, 'with-output.md');
      const outputDir = path.join(ws.tasksDir, 'with-output_output');
      fs.mkdirSync(outputDir);
      fs.writeFileSync(path.join(outputDir, 'result.json'), '{}');

      svc.archiveTask('with-output.md');
      assert.ok(!fs.existsSync(outputDir));
      assert.ok(fs.existsSync(outputDir + '.archived'));
    });

    it('throws TaskError 404 for nonexistent task', () => {
      try {
        svc.archiveTask('nope.md');
        assert.fail('Expected TaskError');
      } catch (err) {
        assert.ok(err instanceof TaskError);
        assert.equal(err.status, 404);
      }
    });
  });

  // --- deleteTaskPermanently ---

  describe('deleteTaskPermanently', () => {
    it('removes task file and returns success', () => {
      const { filePath } = writeTask(ws.tasksDir, 'delete-me.md');
      const result = svc.deleteTaskPermanently('delete-me.md');
      assert.deepEqual(result, { ok: true, deleted: true });
      assert.ok(!fs.existsSync(filePath));
    });

    it('removes output directory if it exists', () => {
      writeTask(ws.tasksDir, 'del-with-output.md');
      const outputDir = path.join(ws.tasksDir, 'del-with-output_output');
      fs.mkdirSync(outputDir);
      fs.writeFileSync(path.join(outputDir, 'data.txt'), 'hello');

      svc.deleteTaskPermanently('del-with-output.md');
      assert.ok(!fs.existsSync(outputDir));
    });

    it('logs deletion to events.jsonl', () => {
      writeTask(ws.tasksDir, 'logged-delete.md');
      svc.deleteTaskPermanently('logged-delete.md');

      const eventsPath = path.join(ws.root, 'MEMORY', 'events.jsonl');
      assert.ok(fs.existsSync(eventsPath));
      const content = fs.readFileSync(eventsPath, 'utf8');
      const entry = JSON.parse(content.trim());
      assert.equal(entry.type, 'task_deleted');
      assert.equal(entry.task, 'logged-delete.md');
    });

    it('throws TaskError 404 for nonexistent task', () => {
      try {
        svc.deleteTaskPermanently('nope.md');
        assert.fail('Expected TaskError');
      } catch (err) {
        assert.ok(err instanceof TaskError);
        assert.equal(err.status, 404);
      }
    });
  });

  // --- getTaskOutputDir ---

  describe('getTaskOutputDir', () => {
    it('returns correct output directory path', () => {
      const dir = svc.getTaskOutputDir('hello.md');
      assert.equal(dir, path.join(ws.tasksDir, 'hello_output'));
    });

    it('returns correct path for project-scoped task', () => {
      const dir = svc.getTaskOutputDir('Work/report.md');
      assert.equal(dir, path.join(ws.tasksDir, 'Work', 'report_output'));
    });
  });

  // --- getResult ---

  describe('getResult', () => {
    it('returns null when output directory does not exist', () => {
      const result = svc.getResult('no-output.md');
      assert.equal(result, null);
    });

    it('reads result.json from output directory', () => {
      writeTask(ws.tasksDir, 'has-result.md');
      const outputDir = path.join(ws.tasksDir, 'has-result_output');
      fs.mkdirSync(outputDir);
      fs.writeFileSync(path.join(outputDir, 'result.json'), JSON.stringify({ score: 95 }));

      const result = svc.getResult('has-result.md');
      assert.deepEqual(result, { score: 95 });
    });

    it('reads result.json from date-stamped subdirectory', () => {
      writeTask(ws.tasksDir, 'recurring.md');
      const outputDir = path.join(ws.tasksDir, 'recurring_output');
      const dateDir = path.join(outputDir, '2026-02-20');
      fs.mkdirSync(dateDir, { recursive: true });
      fs.writeFileSync(path.join(dateDir, 'result.json'), JSON.stringify({ date: '2026-02-20' }));

      const result = svc.getResult('recurring.md');
      assert.deepEqual(result, { date: '2026-02-20' });
    });
  });

  // --- getSessionEvents ---

  describe('getSessionEvents', () => {
    it('returns empty events when output directory does not exist', () => {
      const result = svc.getSessionEvents('no-output.md');
      assert.deepEqual(result.events, []);
      assert.equal(result.sessionFile, null);
    });

    it('reads .jsonl file from output directory', () => {
      writeTask(ws.tasksDir, 'with-session.md');
      const outputDir = path.join(ws.tasksDir, 'with-session_output');
      fs.mkdirSync(outputDir);
      const lines = [
        JSON.stringify({ type: 'start', ts: 1 }),
        JSON.stringify({ type: 'end', ts: 2 }),
      ].join('\n');
      fs.writeFileSync(path.join(outputDir, '2026-02-20T10-00-00-000Z_0a1b2c3d.jsonl'), lines);

      const result = svc.getSessionEvents('with-session.md');
      assert.equal(result.events.length, 2);
      assert.equal(result.events[0].type, 'start');
      assert.equal(result.events[0]._index, 0);
      assert.ok(result.sessionFile);
    });
  });

  describe('getSessionEvents beside trace.jsonl', () => {
    it('reads the session file, never trace.jsonl, when both sit in the output dir', () => {
      // "trace.jsonl" sorts after "2026-..." descending, so a name sort alone picks it.
      // The file choice itself is core/jsonl.js#findRunSessionFile (test/run-session-file.test.js).
      writeTask(ws.tasksDir, 'traced.md');
      const outputDir = path.join(ws.tasksDir, 'traced_output');
      fs.mkdirSync(outputDir);
      fs.writeFileSync(path.join(outputDir, '2026-09-28T13-13-44-744Z_abc.jsonl'), JSON.stringify({ type: 'session' }));
      fs.writeFileSync(path.join(outputDir, 'trace.jsonl'), JSON.stringify({
        type: 'session_start', ts: '2026-09-28T13:13:45.808Z', sessionFile: '2026-09-28T13-13-44-744Z_abc.jsonl',
      }));

      const result = svc.getSessionEvents('traced.md');
      assert.equal(result.events[0].type, 'session');
      assert.match(result.sessionFile, /abc\.jsonl$/);
    });
  });

  // --- getTrace ---

  describe('getTrace', () => {
    it('returns empty events when output directory does not exist', () => {
      const result = svc.getTrace('no-output.md');
      assert.deepEqual(result.events, []);
      assert.equal(result.tracePath, null);
    });

    it('reads trace.jsonl from output directory', () => {
      writeTask(ws.tasksDir, 'with-trace.md');
      const outputDir = path.join(ws.tasksDir, 'with-trace_output');
      fs.mkdirSync(outputDir);
      const lines = [
        JSON.stringify({ phase: 'plan', step: 1 }),
        JSON.stringify({ phase: 'execute', step: 2 }),
      ].join('\n');
      fs.writeFileSync(path.join(outputDir, 'trace.jsonl'), lines);

      const result = svc.getTrace('with-trace.md');
      assert.equal(result.events.length, 2);
      assert.equal(result.events[0].phase, 'plan');
      assert.equal(result.tracePath, 'trace.jsonl');
    });
  });

  // --- listOutputFiles ---

  describe('listOutputFiles', () => {
    it('returns empty arrays when output directory does not exist', () => {
      const result = svc.listOutputFiles('no-output.md');
      assert.deepEqual(result, { files: [], folders: [] });
    });

    it('lists files recursively and tracks top-level folders', () => {
      writeTask(ws.tasksDir, 'with-files.md');
      const outputDir = path.join(ws.tasksDir, 'with-files_output');
      const dateDir = path.join(outputDir, '2026-02-20');
      fs.mkdirSync(dateDir, { recursive: true });
      fs.writeFileSync(path.join(outputDir, 'result.json'), '{}');
      fs.writeFileSync(path.join(dateDir, 'data.txt'), 'hello');

      const result = svc.listOutputFiles('with-files.md');
      assert.equal(result.files.length, 2);
      assert.ok(result.folders.includes('2026-02-20'));

      // Verify file names use forward slashes
      const dataFile = result.files.find(f => f.name.includes('data.txt'));
      assert.ok(dataFile);
      assert.ok(dataFile.name.includes('/'));
      assert.ok(!dataFile.name.includes('\\'));
    });

    it('skips .trash folder', () => {
      writeTask(ws.tasksDir, 'with-trash.md');
      const outputDir = path.join(ws.tasksDir, 'with-trash_output');
      const trashDir = path.join(outputDir, '.trash');
      fs.mkdirSync(trashDir, { recursive: true });
      fs.writeFileSync(path.join(trashDir, 'old.txt'), 'archived');
      fs.writeFileSync(path.join(outputDir, 'current.txt'), 'active');

      const result = svc.listOutputFiles('with-trash.md');
      assert.equal(result.files.length, 1);
      assert.equal(result.files[0].name, 'current.txt');
    });
  });

  // --- TaskError ---

  describe('TaskError', () => {
    it('has correct name and status properties', () => {
      const err = new TaskError('not found', 404);
      assert.equal(err.name, 'TaskError');
      assert.equal(err.message, 'not found');
      assert.equal(err.status, 404);
      assert.ok(err instanceof Error);
    });

    it('defaults to status 500', () => {
      const err = new TaskError('server error');
      assert.equal(err.status, 500);
    });
  });
});
