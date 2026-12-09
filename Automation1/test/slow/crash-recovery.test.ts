import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const childScript = fileURLToPath(new URL("../fixtures/crash-worker-child.ts", import.meta.url));
const automationDirectory = dirname(dirname(dirname(childScript)));
const tsxLoader = new URL("../../node_modules/tsx/dist/loader.mjs", import.meta.url).href;

// Per-plan false-crash control: repeat the kill/recover cycle CRASH_REPEAT
// times (default 1 for the standing suite; run CRASH_REPEAT=5 at closeout).
// Each cycle costs roughly the ~30s upstream lease reclaim, so 5x is a
// closeout gate, not the standing suite.
const repeat = Math.max(1, Number.parseInt(process.env.CRASH_REPEAT ?? "1", 10));

function waitFor(path: string, timeoutMs: number): Promise<void> {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (existsSync(path)) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - startedAt > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out waiting for ${path}`));
      }
    }, 25);
  });
}

function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    const killed = spawn("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore" });
    killed.once("exit", () => resolve());
  });
}

function runChild(mode: "start" | "resume", directory: string) {
  return spawn(
    process.execPath,
    ["--import", tsxLoader, childScript, mode, directory],
    {
      cwd: automationDirectory,
      stdio: "ignore",
    },
  );
}

test(`replays completed steps after forced termination without repeating them (${repeat}x)`, { timeout: repeat * 90_000 }, async () => {
  for (let cycle = 0; cycle < repeat; cycle += 1) {
    const directory = mkdtempSync(join(tmpdir(), "automation1-crash-"));
    const readyFile = join(directory, "third-step-started");
    const completedFile = join(directory, "completed.json");
    let first: ReturnType<typeof runChild> | undefined;
    let resumed: ReturnType<typeof runChild> | undefined;

    try {
      first = runChild("start", directory);
      await waitFor(readyFile, 5_000);
      await killTree(first.pid as number);
      first = undefined;

      resumed = runChild("resume", directory);
      const resumedProcess = resumed;
      await waitFor(completedFile, 45_000);
      await new Promise<void>((resolve) => resumedProcess.once("exit", () => resolve()));
      resumed = undefined;

      assert.deepEqual(JSON.parse(readFileSync(completedFile, "utf8")), {
        firstStepExecutions: 1,
        secondStepExecutions: 1,
        thirdStepExecutions: 2,
      }, `cycle ${cycle + 1} per-step counters`);
    } finally {
      if (first && !first.killed) first.kill();
      if (resumed && !resumed.killed) resumed.kill();
      rmSync(directory, { recursive: true, force: true });
    }
  }
});