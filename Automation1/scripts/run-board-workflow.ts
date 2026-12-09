import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createCapturedCapabilities } from "../src/capabilities/captured.js";
import { resolveDataRoot } from "../src/runtime/data-root.js";
import { createSqliteRuntime } from "../src/runtime/openworkflow-runtime.js";
import { createBoardPipeline } from "../src/workflows/board-pipeline.js";

/**
 * CLI: execute the real Board-action workflow to completion against a
 * persistent data root, then report the run and its captured writes.
 *
 * Usage:
 *   node --import tsx scripts/run-board-workflow.ts [--data-root=<dir>]
 *       [--trigger=<identity>] [--items=<n>] [--fail-item=<id>]
 *
 * The database and captured-write store are left in place (never deleted), so
 * the run can be inspected afterward with scripts/inspect-run.ts and exported
 * to the web workspace with scripts/export-live-runs.ts.
 */

function parseArgs(argv: string[]): {
  dataRoot: string;
  triggerIdentity: string;
  itemCount: number;
  failItem: string | undefined;
} {
  const args: Record<string, string | undefined> = {};
  for (const arg of argv) {
    const match = arg.match(/^--([^=]+)=(.*)$/);
    if (match) args[match[1]] = match[2];
  }
  const dataRoot = resolveDataRoot({
    explicit: args["data-root"],
    env: process.env.AUTOMATION1_DATA_DIR,
    default: ".data",
  });
  const itemCount = args["items"] === undefined ? 3 : Number(args["items"]);
  if (!Number.isInteger(itemCount) || itemCount < 1 || itemCount > 10) {
    throw new Error(`--items must be an integer in 1..10 (got ${args["items"]})`);
  }
  return {
    dataRoot,
    triggerIdentity:
      args["trigger"] ??
      `board-minutes-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}`,
    itemCount,
    failItem: args["fail-item"],
  };
}

const { dataRoot, triggerIdentity, itemCount, failItem } = parseArgs(process.argv.slice(2));
mkdirSync(dataRoot, { recursive: true });

const captured = createCapturedCapabilities({ dataRoot });
const runtime = createSqliteRuntime({ databasePath: join(dataRoot, "workflow.sqlite") });

let researchCalls = 0;
const pipeline = createBoardPipeline({
  triggerIdentity,
  capabilities: {
    extract: async (document) => document.items,
    research: async (item) => {
      researchCalls += 1;
      // Deterministic transient failure on the requested item (defaults to the
      // second research item) so the run shows a real retried attempt.
      if (item.id === failItem && researchCalls < 3) {
        throw new Error("ECONNRESET: simulated transient research failure");
      }
      return { id: item.id, note: `research:${item.id}` };
    },
    task: captured.task,
    message: captured.message,
  },
  sleep: "10ms",
});

const items = Array.from({ length: itemCount }, (_, index) => ({
  id: ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"][index],
  title: `Item ${index + 1}`,
  // First item is a plain note (no research): exercises the branch.
  requiresResearch: index !== 0,
}));
const defaultFail =
  items.filter((item) => item.requiresResearch).map((item) => item.id)[1] ?? "two";

try {
  runtime.register(pipeline.workflow);
  await runtime.start();

  const startedAt = new Date();
  const run = await runtime.startRun(
    pipeline.workflow,
    {
      eventId: `event-${Date.now()}`,
      items,
    },
    { idempotencyKey: triggerIdentity },
  );
  await run.result();
  const finishedAt = new Date();

  const inspection = await runtime.inspect(run.id);
  if (!inspection) throw new Error(`Run ${run.id} was not found after execution`);

  const summary = {
    dataRoot,
    run: {
      id: run.id,
      status: inspection.status,
      attempts: inspection.attempts,
      durationMs: finishedAt.getTime() - startedAt.getTime(),
      triggerIdentity,
    },
    steps: inspection.steps,
    captured: {
      tasks: await captured.captured.tasks(),
      messages: await captured.captured.messages(),
    },
    researchCalls,
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  process.stdout.write(`\nInspect later with: npm run inspect-run -- ${join(dataRoot, "workflow.sqlite")} ${run.id}\n`);
} finally {
  await runtime.stop();
  captured.close();
}
