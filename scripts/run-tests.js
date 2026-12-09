/**
 * The root test runner behind `npm test`. It refuses to run the whole suite by accident:
 * 602 test files, browser end-to-end runs among them, one file at a time.
 *
 * Usage: npm test -- <test files...>    run exactly those files
 *        npm run test:changed [-- --list] the tests that cover the files changed since HEAD
 *                                         (--list prints them on stdout instead of running)
 *        npm run test:all                 the full suite: test/*.test.js + scripts/automation/test/*.test.ts
 *
 * --changed maps each changed source file to the tests that import it by basename, plus any
 * changed test file. Client files (scripts/dashboard/client) are named on stderr: they have
 * their own suite. Exit code is the test run's; 2 = usage error, 1 = code changed but no
 * test covers it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE_ARGS = ['--import', 'tsx/esm', '--test', '--test-timeout', '600000', '--test-concurrency', '1'];
const FULL = ['test/*.test.js', 'scripts/automation/test/*.test.ts'];
const CLIENT = 'scripts/dashboard/client/';
const CODE = /\.(js|mjs|cjs|ts)$/;
const TEST = /\.test\.(js|mjs|ts)$/;
const USAGE = 'usage: npm test -- <test files...> | npm run test:changed [-- --list] | npm run test:all';

function git(args) {
  return execFileSync('git', ['-c', 'core.safecrlf=false', ...args], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
}

/** Pick the tests covering `changed`. Pure: `readTest(file)` returns a test file's source. */
export function selectTests(changed, testFiles, readTest) {
  const selected = new Set();
  const unmapped = [];
  const client = [];
  for (const file of changed) {
    if (file.startsWith(CLIENT)) { if (CODE.test(file) || file.endsWith('.tsx')) client.push(file); continue; }
    if (!CODE.test(file)) continue;
    if (TEST.test(file)) { if (testFiles.includes(file)) selected.add(file); continue; }
    const base = path.basename(file).replace(CODE, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const imports = new RegExp(`[/'"]${base}(\\.(js|mjs|cjs|ts))?['"]`);
    const hits = testFiles.filter((t) => imports.test(readTest(t)));
    if (hits.length === 0) unmapped.push(file);
    hits.forEach((t) => selected.add(t));
  }
  return { tests: [...selected].sort(), unmapped, client };
}

function changedFiles() {
  return [...new Set([...git(['diff', '--name-only', 'HEAD']), ...git(['ls-files', '--others', '--exclude-standard'])])]
    .filter((f) => fs.existsSync(path.join(ROOT, f)));
}

function runNode(files) {
  const r = spawnSync(process.execPath, [...NODE_ARGS, ...files], { cwd: ROOT, stdio: 'inherit' });
  return r.status ?? 1;
}

function main(argv) {
  if (argv.length === 0) {
    console.error(`${USAGE}\nnpm test needs the test files to run; the full suite is npm run test:all (gates only).`);
    return 2;
  }
  if (argv[0] === '--all') return runNode(FULL);
  if (argv[0] !== '--changed') return runNode(argv);
  const testFiles = git(['ls-files', '-co', '--exclude-standard', '--', '*.test.js', '*.test.mjs', '*.test.ts']).filter((f) => !f.startsWith(CLIENT));
  const { tests, unmapped, client } = selectTests(changedFiles(), testFiles,
    (t) => fs.readFileSync(path.join(ROOT, t), 'utf8'));
  if (client.length) console.error(`client files changed (run the client suite for them): ${client.join(' ')}`);
  if (unmapped.length) console.error(`no test imports: ${unmapped.join(' ')}`);
  if (argv.includes('--list')) { tests.forEach((t) => console.log(t)); return 0; }
  if (tests.length === 0) {
    if (unmapped.length) { console.error('test:changed: code changed but no test covers it'); return 1; }
    console.error('test:changed: no server-side code changed; nothing to run');
    return 0;
  }
  console.error(`test:changed: ${tests.length} file(s): ${tests.join(' ')}`);
  return runNode(tests);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
