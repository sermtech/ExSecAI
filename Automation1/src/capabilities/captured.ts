import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveDataRoot } from "../runtime/data-root.js";

export interface TaskWrite {
  title: string;
  idempotencyKey: string;
}

export interface MessageWrite {
  text: string;
  idempotencyKey: string;
}

export interface CapturedCapabilities {
  task: {
    create(write: TaskWrite): Promise<void>;
  };
  message: {
    send(write: MessageWrite): Promise<void>;
  };
  captured: {
    tasks(): Promise<TaskWrite[]>;
    messages(): Promise<MessageWrite[]>;
  };
  close(): void;
}

/**
 * Deterministic fakes for outward writes. They are captured, never performed:
 * the row is inserted once per trigger-derived idempotency key. A write with
 * a runId-based or too-short key is refused loudly -- the lint-rule-7 lesson
 * applied at the store boundary, not just in a lint.
 */
const MIN_KEY_SEGMENTS = 4; // automationId:triggerKind:triggerIdentity:stepId

function requireTriggerDerivedKey(key: string): void {
  if (key.startsWith("run-") || key.split(":").length < MIN_KEY_SEGMENTS) {
    throw new Error(
      `Captured writes require a trigger-derived idempotency key ` +
      `(automationId:triggerKind:triggerIdentity:stepId): ${key}`,
    );
  }
}

export function createCapturedCapabilities(options: {
  directory?: string;
  dataRoot?: string;
}): CapturedCapabilities {
  const directory =
    options.directory ??
    join(resolveDataRoot({ explicit: options.dataRoot, env: process.env.AUTOMATION1_DATA_DIR, default: ".data" }), "captured");
  mkdirSync(directory, { recursive: true });
  const database = new DatabaseSync(join(directory, "captured-writes.sqlite"));
  database.exec(`
    CREATE TABLE IF NOT EXISTS captured_tasks (
      idempotency_key TEXT PRIMARY KEY,
      title TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS captured_messages (
      idempotency_key TEXT PRIMARY KEY,
      text TEXT NOT NULL
    ) STRICT;
  `);

  return {
    task: {
      async create(write) {
        requireTriggerDerivedKey(write.idempotencyKey);
        database
          .prepare("INSERT OR IGNORE INTO captured_tasks (idempotency_key, title) VALUES (?, ?)")
          .run(write.idempotencyKey, write.title);
      },
    },
    message: {
      async send(write) {
        requireTriggerDerivedKey(write.idempotencyKey);
        database
          .prepare("INSERT OR IGNORE INTO captured_messages (idempotency_key, text) VALUES (?, ?)")
          .run(write.idempotencyKey, write.text);
      },
    },
    close() {
      database.close();
    },
    captured: {
      async tasks() {
        return database
          .prepare("SELECT title, idempotency_key AS idempotencyKey FROM captured_tasks ORDER BY rowid")
          .all()
          .map((row) => ({
            title: String(row.title),
            idempotencyKey: String(row.idempotencyKey),
          }));
      },
      async messages() {
        return database
          .prepare("SELECT text, idempotency_key AS idempotencyKey FROM captured_messages ORDER BY rowid")
          .all()
          .map((row) => ({
            text: String(row.text),
            idempotencyKey: String(row.idempotencyKey),
          }));
      },
    },
  };
}