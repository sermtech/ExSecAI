/**
 * Home "Today" todos: <DATA_ROOT>/MEMORY/TODO.md through the manager CLI
 * (E:/PROJECTS/toolbox, `todo list --json | add | done | reopen | edit`), which
 * is the ONE definition site of the file's format -- this module never parses
 * or rewrites the file itself. Spec docs/plans/2026-10-28-home-today.md (AC8).
 */
import { spawn } from 'node:child_process';
import path from 'node:path';

/** Cap on rows kept in the snapshot (the client slices to `rows`). */
const CAP = 50;

function runCli({ python, cli, args, spawnImpl = spawn }) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(python, ['-X', 'utf8', cli, ...args], {
      windowsHide: true,
      timeout: 30_000,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error((stderr || stdout).trim().slice(0, 300) || `manager CLI exited ${code}`));
      resolve(stdout);
    });
  });
}

/**
 * @param {{cli: string|null, memoryDir: string, dataRoot: string, python: string, spawnImpl?: any}} o
 * @returns {Promise<{openCount: number, items: object[], file: string}>}
 */
export async function readTodos({ cli, memoryDir, dataRoot, python, spawnImpl }) {
  if (!cli) throw new Error('The todo CLI is not set (Settings > Home > Todo CLI path)');
  const out = await runCli({ python, cli, args: ['todo', 'list', '--project', memoryDir, '--json'], spawnImpl });
  let body;
  try { body = JSON.parse(out); } catch { throw new Error(`manager todo list --json did not answer JSON: ${out.slice(0, 120)}`); }
  const open = body.todos.filter((t) => !t.done);
  return {
    openCount: open.length,
    items: open.slice().reverse().slice(0, CAP).map((t) => ({
      line: t.line, raw: t.raw, text: t.text, route: t.route, why: t.why, date: t.date, who: t.who, done: t.done,
    })),
    file: path.relative(dataRoot, body.file).split(path.sep).join('/'),
  };
}

/**
 * One write. `raw` (the whole current line) is the match, so a line another
 * writer changed meanwhile is refused by the CLI rather than misapplied.
 * @param {{cli: string|null, memoryDir: string, python: string, spawnImpl?: any,
 *          action: 'add'|'done'|'reopen'|'edit', raw?: string, text?: string, line?: string}} o
 */
export async function writeTodo({ cli, memoryDir, python, spawnImpl, action, raw, text, line }) {
  if (!cli) throw new Error('The todo CLI is not set (Settings > Home > Todo CLI path)');
  const args = action === 'add' ? ['todo', 'add', memoryDir, line]
    : action === 'edit' ? ['todo', 'edit', memoryDir, raw, text]
      : ['todo', action, memoryDir, raw];
  await runCli({ python, cli, args, spawnImpl });
}

/**
 * The line `todo add` writes (it writes verbatim). Plain text gets the file's
 * `<what> | <why> | <date> <who>` shape; text that already has " | " is the
 * owner's own full line and is kept as typed.
 */
export function composeTodoLine(text, today) {
  const t = String(text ?? '').trim();
  if (!t) throw new Error('A todo cannot be empty');
  if (/[\r\n]/.test(t)) throw new Error('A todo must be one line');
  return t.includes(' | ') ? t : `${t} | added on Home | ${today} owner`;
}
