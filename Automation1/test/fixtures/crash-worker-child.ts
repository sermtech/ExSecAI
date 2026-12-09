import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OpenWorkflow } from "openworkflow";
import { BackendSqlite } from "openworkflow/sqlite";
import { defineAutomation, deriveKey } from "../../src/runtime/automation-definition.js";

const [mode, directory] = process.argv.slice(2) as ["start" | "resume", string];
if ((mode !== "start" && mode !== "resume") || !directory) {
  throw new Error("Usage: crash-worker-child.ts <start|resume> <directory>");
}

const countsFile = join(directory, "counts.json");
const readyFile = join(directory, "third-step-started");
const completedFile = join(directory, "completed.json");
const triggerIdentity = "crash-fixture-1";

function increment(name: "firstStepExecutions" | "secondStepExecutions" | "thirdStepExecutions") {
  const counts = existsSync(countsFile)
    ? JSON.parse(readFileSync(countsFile, "utf8")) as Record<string, number>
    : { firstStepExecutions: 0, secondStepExecutions: 0, thirdStepExecutions: 0 };
  counts[name] += 1;
  writeFileSync(countsFile, JSON.stringify(counts), "utf8");
}

const backend = BackendSqlite.connect(join(directory, "workflow.sqlite"));
const automation = new OpenWorkflow({ backend });
const workflow = defineAutomation(
  { name: "crash-recovery" },
  async ({ step }) => {
    await step.run({ name: "first" }, () => increment("firstStepExecutions"));
    await step.run({ name: "second" }, () => increment("secondStepExecutions"));
    await step.run({ name: "third" }, async () => {
      increment("thirdStepExecutions");
      if (mode === "start") {
        writeFileSync(readyFile, "ready", "utf8");
        await new Promise<void>(() => undefined);
      }
    });
    return "done";
  },
);
automation.implementWorkflow(workflow.implementation.spec, workflow.implementation.fn);
const worker = automation.newWorker({ concurrency: 1 });
await worker.start();

if (mode === "start") {
  await automation.runWorkflow(workflow.implementation.spec, undefined, { idempotencyKey: deriveKey("crash-recovery", "manual", triggerIdentity, "run") });
  await new Promise<void>(() => undefined);
}

const handle = await automation.runWorkflow(workflow.implementation.spec, undefined, { idempotencyKey: deriveKey("crash-recovery", "manual", triggerIdentity, "run") });
await handle.result({ timeoutMs: 40_000 });
writeFileSync(completedFile, readFileSync(countsFile, "utf8"), "utf8");
await worker.stop();
await backend.stop();