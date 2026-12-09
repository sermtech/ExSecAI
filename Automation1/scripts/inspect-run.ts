import { BackendSqlite } from "openworkflow/sqlite";

const [databasePath, runId] = process.argv.slice(2);
if (!databasePath || !runId) {
  throw new Error("Usage: node --import tsx scripts/inspect-run.ts <sqlite-path> <run-id>");
}

const backend = BackendSqlite.connect(databasePath, { runMigrations: false });
try {
  const run = await backend.getWorkflowRun({ workflowRunId: runId });
  if (!run) throw new Error(`Workflow run ${runId} does not exist`);

  const steps = await backend.listStepAttempts({ workflowRunId: runId, limit: 100 });
  process.stdout.write(`${JSON.stringify({
    v: 1,
    id: run.id,
    status: run.status,
    attempts: run.attempts,
    steps: steps.data.map((step) => ({
      name: step.stepName,
      status: step.status,
      kind: step.kind,
    })),
  })}\n`);
} finally {
  await backend.stop();
}