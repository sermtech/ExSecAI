/**
 * start.bat / stop.bat for command-line PRD and goal loops (owner's ruling,
 * 2026-09-27): written on EVERY command-line start so they match the flags last
 * used; start.bat opens a visible window whose output also goes to
 * ralph-loop.log; stop.bat asks for a graceful stop (a STOP file, honoured
 * between iterations) and `stop.bat now` kills the loop's process tree after
 * checking the recorded PID really is this loop. Never for a dashboard-owned
 * folder (ralph-loop.json), which the dashboard starts and stops itself.
 */

import { describe, it, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync, spawnSync } from 'child_process';
import { writeLaunchers, batQuote } from '../scripts/ralph/launchers.ts';
import { runRalphLoop } from '../scripts/ralph/ralph.ts';

const RALPH = path.join(import.meta.dirname, '..', 'scripts', 'ralph', 'ralph.ts');
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'ignore', windowsHide: true });
const PRD = '# PRD\n\n### US-001: One [Priority: 1]\n- [ ] a\n\n### US-002: Two [Priority: 2]\n- [ ] b\n';

function repo(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  git(dir, 'init'); git(dir, 'config', 'user.email', 't@l'); git(dir, 'config', 'user.name', 'l');
  fs.writeFileSync(path.join(dir, 'prd.md'), PRD);
  git(dir, 'add', '-A'); git(dir, 'commit', '-m', 'seed');
  return dir;
}

describe('batQuote', () => {
  it('quotes an argument with a space and doubles a percent sign', () => {
    assert.equal(batQuote('node x.mjs'), '"node x.mjs"');
    assert.equal(batQuote('50%'), '50%%');
    assert.equal(batQuote('a b%'), '"a b%%"');
    assert.equal(batQuote('--agent'), '--agent');
  });
  it('refuses an argument holding a double quote rather than writing a broken start.bat', () => {
    assert.throws(() => batQuote('say "hi"'), /double quote/);
  });
});

describe('writeLaunchers', () => {
  let dir;
  beforeEach(() => { dir = repo('launch-'); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const opts = (over = {}) => ({
    loopDir: dir, name: 'US demo', launchCwd: 'C:\\work dir', nodePath: 'C:\\Program Files\\nodejs\\node.exe',
    tsxCli: 'E:\\code\\node_modules\\tsx\\dist\\cli.mjs', ralphScript: 'E:\\code\\scripts\\ralph\\ralph.ts',
    args: ['--prd', 'TMP/x/prd.md', '--generic-cmd', 'node a.mjs'], dataRoot: 'D:\\ExSecAI-Data', modePath: 'TMP/x/prd.md', ...over,
  });

  it('start.bat clears a stale STOP, sets the data root, titles the window and runs ralph with --log', () => {
    writeLaunchers(opts());
    const s = fs.readFileSync(path.join(dir, 'start.bat'), 'utf8');
    assert.match(s, /if exist STOP del STOP/);
    assert.match(s, /set "EXSECAI_DATA_DIR=D:\\ExSecAI-Data"/);
    assert.match(s, /title ralph: US demo/);
    assert.match(s, /cd \/d "C:\\work dir"/);
    assert.ok(s.includes('"C:\\Program Files\\nodejs\\node.exe" "E:\\code\\node_modules\\tsx\\dist\\cli.mjs" "E:\\code\\scripts\\ralph\\ralph.ts" --prd TMP/x/prd.md --generic-cmd "node a.mjs" --log'),
      `command line not found in:\n${s}`);
    assert.ok(s.includes('\r\n'), 'a .bat needs CRLF line endings');
  });

  it('a loop with no data root writes no EXSECAI_DATA_DIR line', () => {
    writeLaunchers(opts({ dataRoot: null }));
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'start.bat'), 'utf8'), /EXSECAI_DATA_DIR/);
  });

  it('stop.bat writes STOP by default and kills a CHECKED pid with "now"', () => {
    writeLaunchers(opts());
    const s = fs.readFileSync(path.join(dir, 'stop.bat'), 'utf8');
    assert.match(s, /> STOP/);
    assert.match(s, /"%~1"=="now"/);
    assert.match(s, /\.ralph\.pid/);
    assert.match(s, /ralph\.ts/, 'the PID is not checked against the command line');
    assert.match(s, /taskkill \/T \/F \/PID/);
  });

  it('the launchers, pid file, log and STOP never show in git', () => {
    writeLaunchers(opts());
    for (const f of ['.ralph.pid', 'ralph-loop.log', 'STOP', 'trace.jsonl', '.ralph-pi-runner.mjs']) fs.writeFileSync(path.join(dir, f), 'x');
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }).trim(), '');
  });
});

test('PRD mode honours a STOP file between iterations, as goal mode does', async () => {
  const dir = repo('launch-stop-');
  try {
    fs.writeFileSync(path.join(dir, 'STOP'), 'stop');
    let called = false;
    const realExit = process.exit;
    let code = null;
    process.exit = ((c) => { code = c; throw new Error('__exit'); });
    try {
      await runRalphLoop({
        agent: { name: 'fake', isAvailable: async () => true, execute: async () => { called = true; return { output: '', exitCode: 0, durationMs: 1 }; } },
        prdPath: path.join(dir, 'prd.md'), promptPath: path.join(import.meta.dirname, '..', 'scripts', 'ralph', 'PROMPT.md'),
        progressPath: path.join(dir, 'progress.md'), maxIterations: 2, timeoutMs: 10000, delayMs: 0,
        completionSignal: '<promise>COMPLETE</promise>', dryRun: false, verbose: false, verifyEdits: false, stuckThreshold: 3,
      });
    } catch (err) { if (err.message !== '__exit') throw err; } finally { process.exit = realExit; }
    assert.equal(called, false, 'an iteration ran despite STOP');
    assert.equal(code, null, `a requested stop exited ${code}, not cleanly`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

describe('command-line wiring (real ralph process)', () => {
  let dir;
  beforeEach(() => { dir = repo('launch-cli-'); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = (extra = []) => spawnSync(process.execPath, ['--import', 'tsx/esm', RALPH, '--prd', path.join(dir, 'prd.md'),
    '--agent', 'generic', '--generic-cmd', 'node --version', '--max-iterations', '1', '--delay', '0', ...extra],
    { encoding: 'utf8', windowsHide: true, timeout: 120000 });

  it('a CLI run writes start.bat and stop.bat, and removes its pid file on exit', () => {
    run();
    assert.ok(fs.existsSync(path.join(dir, 'start.bat')));
    assert.ok(fs.existsSync(path.join(dir, 'stop.bat')));
    assert.equal(fs.existsSync(path.join(dir, '.ralph.pid')), false, 'stale pid file left behind');
  });

  it('--log copies the console output to the file', () => {
    const log = path.join(dir, 'ralph-loop.log');
    run(['--log', log]);
    assert.match(fs.readFileSync(log, 'utf8'), /Ralph Loop Runner/);
  });

  it('a dry run and a dashboard-owned folder get no launchers', () => {
    run(['--dry-run']);
    assert.equal(fs.existsSync(path.join(dir, 'start.bat')), false, 'dry run wrote launchers');
    fs.writeFileSync(path.join(dir, 'ralph-loop.json'), '{}');
    run();
    assert.equal(fs.existsSync(path.join(dir, 'start.bat')), false, 'dashboard-owned folder got launchers');
  });
});

describe('stop.bat run for real through cmd.exe', { skip: process.platform !== 'win32' }, () => {
  let dir;
  beforeEach(() => {
    dir = repo('launch-stopbat-');
    writeLaunchers({
      loopDir: dir, name: 'x', launchCwd: dir, nodePath: process.execPath, tsxCli: 'cli.mjs', ralphScript: 'ralph.ts',
      args: ['--prd', 'prd.md'], dataRoot: null, modePath: 'prd.md',
    });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stopNow = () => spawnSync('cmd.exe', ['/c', path.join(dir, 'stop.bat'), 'now'], { encoding: 'utf8', windowsHide: true, timeout: 60000 });

  it('never kills a live process that is not this loop', async () => {
    const { spawn } = await import('child_process');
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
    try {
      fs.writeFileSync(path.join(dir, '.ralph.pid'), String(other.pid));
      const r = stopNow();
      assert.equal(r.status, 1, `refused kill exited ${r.status}: ${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /No running loop matches/);
      assert.doesNotThrow(() => process.kill(other.pid, 0), 'stop.bat now killed an unrelated process');
      assert.ok(fs.existsSync(path.join(dir, '.ralph.pid')), 'the pid file was deleted although nothing was stopped');
    } finally { other.kill(); }
  });

  it('exits 1 with a message for a missing or unusable pid file', () => {
    let r = stopNow();
    assert.equal(r.status, 1);
    assert.match(r.stdout, /No running loop is recorded/);
    fs.writeFileSync(path.join(dir, '.ralph.pid'), 'garbage');
    r = stopNow();
    assert.equal(r.status, 1);
    assert.match(r.stdout, /does not hold a process id/);
  });

  it('plain stop.bat writes STOP and exits 0', () => {
    const r = spawnSync('cmd.exe', ['/c', path.join(dir, 'stop.bat')], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    assert.equal(r.status, 0);
    assert.ok(fs.existsSync(path.join(dir, 'STOP')));
  });
});

describe('--detach: the loop outlives whatever started it', { skip: process.platform !== 'win32' }, () => {
  let dir;
  const slow = path.join(os.tmpdir(), 'ralph-detach-slow-agent.mjs');
  beforeEach(() => {
    dir = repo('launch-detach-');
    fs.writeFileSync(slow, "let p='';process.stdin.on('data',d=>p+=d);process.stdin.on('end',()=>setTimeout(()=>{},30000));");
  });
  afterEach(() => {
    spawnSync('cmd.exe', ['/c', path.join(dir, 'stop.bat'), 'now'], { windowsHide: true, timeout: 60000 });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns at once, and the loop keeps running on its own with a log and a pid file', async () => {
    const t0 = Date.now();
    const r = spawnSync(process.execPath, ['--import', 'tsx/esm', RALPH, '--prd', path.join(dir, 'prd.md'),
      '--agent', 'generic', '--generic-cmd', `node ${slow}`, '--max-iterations', '3', '--delay', '0', '--detach'],
      { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(Date.now() - t0 < 40000, 'the launcher waited for the loop');
    assert.match(r.stdout, /background \(pid \d+\)/);
    const pidFile = path.join(dir, '.ralph.pid');
    const log = path.join(dir, 'ralph-loop.log');
    for (let i = 0; i < 60 && !(fs.existsSync(pidFile) && fs.existsSync(log) && /Iteration 1 of 3/.test(fs.readFileSync(log, 'utf8'))); i++) {
      await new Promise((res) => setTimeout(res, 500));
    }
    assert.ok(fs.existsSync(pidFile), 'the detached loop wrote no pid file');
    assert.match(fs.readFileSync(log, 'utf8'), /Iteration 1 of 3/, 'the detached loop is not logging');
    assert.doesNotThrow(() => process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 0), 'the detached loop is not alive');
    const stop = spawnSync('cmd.exe', ['/c', path.join(dir, 'stop.bat'), 'now'], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    assert.equal(stop.status, 0, `stop.bat now could not stop the detached loop: ${stop.stdout}`);
  });

  it('refuses --detach with --dry-run or outside PRD/goal', () => {
    for (const extra of [['--prd', path.join(dir, 'prd.md'), '--dry-run'], ['--evolve', path.join(dir, 'x.md')]]) {
      const r = spawnSync(process.execPath, ['--import', 'tsx/esm', RALPH, ...extra, '--agent', 'generic', '--generic-cmd', 'node', '--detach'],
        { encoding: 'utf8', windowsHide: true, timeout: 60000 });
      assert.equal(r.status, 1, `${extra.join(' ')} --detach exited ${r.status}`);
      assert.match(r.stderr, /--detach/);
    }
  });
});
