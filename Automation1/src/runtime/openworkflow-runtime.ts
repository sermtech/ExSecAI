import { OpenWorkflow } from "openworkflow";
import { BackendSqlite } from "openworkflow/sqlite";
import type { AutomationDefinition } from "./automation-definition.js";

export interface SqliteRuntimeRun<Output> {
  id: string;
  result(): Promise<Output>;
}

export interface RunInspection {
  id: string;
  status: string;
  attempts: number;
  steps: Array<{
    name: string;
    status: string;
    kind: string;
  }>;
}

export interface SqliteRuntime {
  register<Input, Output>(workflow: AutomationDefinition<Input, Output>): void;
  start(): Promise<void>;
  stop(): Promise<void>;
  startRun<Input, Output>(
    workflow: AutomationDefinition<Input, Output>,
    input: Input,
    options?: { idempotencyKey?: string },
  ): Promise<SqliteRuntimeRun<Output>>;
  cancel(runId: string): Promise<void>;
  inspect(runId: string): Promise<RunInspection | null>;
  export(runId: string): Promise<string>;
  run<Input, Output>(
    workflow: AutomationDefinition<Input, Output>,
    input: Input,
  ): Promise<Output>;
}

/**
 * SQLite runtime adapter. The ONLY module in the engine that imports the
 * vendor directly. spec/fn types are not exported by openworkflow 0.9.2, so
 * the adapter casts at the boundary and behavior is asserted by tests, never
 * by trusting unexported types.
 */
export function createSqliteRuntime(options: {
  databasePath: string;
}): SqliteRuntime {
  const backend = BackendSqlite.connect(options.databasePath);
  const openWorkflow = new OpenWorkflow({ backend });
  let worker: ReturnType<typeof openWorkflow.newWorker> | undefined;

  return {
    register(workflow) {
      openWorkflow.implementWorkflow(
        workflow.implementation.spec,
        workflow.implementation.fn,
      );
    },
    async start() {
      worker = openWorkflow.newWorker({ concurrency: 1 });
      await worker.start();
    },
    async stop() {
      await worker?.stop();
      await backend.stop();
    },
    async startRun(workflow, input, options) {
      const runOptions = options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : undefined;
      const handle = await openWorkflow.runWorkflow(workflow.implementation.spec, input, runOptions);
      return {
        id: handle.workflowRun.id,
        result: () => handle.result({ timeoutMs: 10_000 }),
      };
    },
    async cancel(runId) {
      await openWorkflow.cancelWorkflowRun(runId);
    },
    async inspect(runId) {
      const run = await backend.getWorkflowRun({ workflowRunId: runId });
      if (!run) return null;
      const response = await backend.listStepAttempts({ workflowRunId: runId, limit: 100 });
      return {
        id: run.id,
        status: run.status,
        attempts: run.attempts,
        steps: response.data.map((step) => ({
          name: step.stepName,
          status: step.status,
          kind: step.kind,
        })),
      };
    },
    async export(runId) {
      const inspection = await this.inspect(runId);
      if (!inspection) throw new Error(`Workflow run ${runId} does not exist`);
      return JSON.stringify(inspection);
    },
    async run(workflow, input) {
      return (await this.startRun(workflow, input)).result();
    },
  };
}