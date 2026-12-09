import { defineAutomation, deriveKey, forEach, type DurableStep } from "../runtime/automation-definition.js";
import type { MessageWrite, TaskWrite } from "../capabilities/captured.js";

export interface BoardItem {
  id: string;
  title: string;
  requiresResearch: boolean;
}

export interface BoardEvent {
  eventId: string;
  items: BoardItem[];
}

export interface BoardPipelineCapabilities {
  extract(document: BoardEvent): Promise<BoardItem[]>;
  research(item: BoardItem): Promise<{ id: string; note: string }>;
  task: {
    create(write: TaskWrite): Promise<void>;
  };
  message: {
    send(write: MessageWrite): Promise<void>;
  };
}

/**
 * Board-action scenario: branch, bounded fan-out (concurrency 2), fan-in
 * (returned arrays), short durable sleep, captured writes exactly once.
 *
 * Every outward-write key derives through `deriveKey` with the trigger
 * identity threaded in -- one format, one site. There is no second
 * definition of the key shape anywhere in this file.
 */
export function createBoardPipeline(options: {
  capabilities: BoardPipelineCapabilities;
  sleep: "10ms" | "1s";
  triggerIdentity: string;
}) {
  const { triggerIdentity } = options;
  const workflow = defineAutomation<BoardEvent, { research: { id: string; note: string }[] }>(
    {
      name: "board-action-research",
      retryPolicy: {
        maximumAttempts: 3,
        initialInterval: "10ms",
        maximumInterval: "10ms",
        backoffCoefficient: 1,
      },
    },
    async ({ input, step }: { input: BoardEvent; step: DurableStep }) => {
      const items = await step.run({ name: "read-and-extract" }, () =>
        options.capabilities.extract(input),
      );

      if (items.length === 0) return { research: [] };
      if (items.length > 10) throw new Error("Board actions exceed the maximum of 10 items");

      const research = await forEach(
        step,
        "research",
        items.filter((item) => item.requiresResearch),
        (item) => options.capabilities.research(item),
        { concurrency: 2 },
      );

      await step.sleep("short-pause", options.sleep);

      await Promise.all(
        items.map((item) =>
          step.run({ name: `task:${item.id}` }, () =>
            options.capabilities.task.create({
              title: item.title,
              idempotencyKey: deriveKey("board-actions", "email", triggerIdentity, `task:${item.id}`),
            }),
          ),
        ),
      );

      await step.run({ name: "notify" }, () =>
        options.capabilities.message.send({
          text: `Created ${items.length} board tasks`,
          idempotencyKey: deriveKey("board-actions", "email", triggerIdentity, "notify"),
        }),
      );

      return { research };
    },
  );

  return { workflow };
}