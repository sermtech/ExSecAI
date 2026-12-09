import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const HIDDEN_DIR = '.exsecai';

/** Run git in `cwd`; returns { code, stdout }. Anything but a clean exit is the caller's to judge. */
async function git(cwd, args) {
  try {
    const { stdout } = await execFileAsync('git', args, { cwd, windowsHide: true });
    return { code: 0, stdout: stdout.trim(), stderr: '' };
  } catch (err) {
    if (typeof err.code !== 'number') throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${err.message}`);
    return { code: err.code, stdout: (err.stdout || '').trim(), stderr: (err.stderr || '').trim() };
  }
}

/**
 * Keep `.exsecai/` out of the project's git status through the repo's LOCAL
 * exclude file (`info/exclude`), which is never committed -- so no tracked file
 * in the project changes. A repo that already ignores it is left alone; a folder
 * that is not a git repo needs nothing. `git rev-parse --git-path` finds the
 * right file in a linked worktree, where `.git` is a file.
 */
async function keepOutOfGit(workDir) {
  const inside = await git(workDir, ['rev-parse', '--is-inside-work-tree']);
  if (inside.code !== 0) {
    if (/not a git repository/i.test(inside.stderr)) return;
    throw new Error(`git rev-parse failed in ${workDir}: ${inside.stderr}`);
  }
  const ignored = await git(workDir, ['check-ignore', '-q', `${HIDDEN_DIR}/`]);
  if (ignored.code === 0) return;
  if (ignored.code !== 1) throw new Error(`git check-ignore failed in ${workDir}: ${ignored.stderr}`);

  const where = await git(workDir, ['rev-parse', '--git-path', 'info/exclude']);
  if (where.code !== 0) throw new Error(`git rev-parse --git-path failed in ${workDir}: ${where.stderr}`);
  const excludeFile = path.resolve(workDir, where.stdout);
  let current = '';
  try {
    current = await fs.readFile(excludeFile, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  await fs.mkdir(path.dirname(excludeFile), { recursive: true });
  const lead = current === '' || current.endsWith('\n') ? '' : '\n';
  await fs.appendFile(excludeFile, `${lead}${HIDDEN_DIR}/\n`);
}

/**
 * The folder a workspace task's deliverables go to:
 * `<workspace>/.exsecai/outputs/<task>/<date>/`. Created here, and kept out of
 * the project's git status. The workspace folder must already exist -- a moved
 * or deleted project fails the run rather than being recreated empty.
 *
 * @param {string} workDir   the resolved workspace directory
 * @param {string} taskBaseName
 * @param {string} dateStamp  yyyy-MM-dd
 * @returns {Promise<string>} the output directory
 */
export async function prepareWorkspaceOutput(workDir, taskBaseName, dateStamp) {
  let stat;
  try {
    stat = await fs.stat(workDir);
  } catch {
    throw new Error(`workspace folder does not exist: ${workDir}`);
  }
  if (!stat.isDirectory()) throw new Error(`workspace folder is not a directory: ${workDir}`);
  const out = path.join(workDir, HIDDEN_DIR, 'outputs', taskBaseName, dateStamp);
  await fs.mkdir(out, { recursive: true });
  await keepOutOfGit(workDir);
  return out;
}
