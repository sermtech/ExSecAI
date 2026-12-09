import path from 'path';
import fs from 'fs';
import { TraceTailer } from '../lib/trace-tailer.js';
import { getTaskOutputDir } from '../../../core/task-scanner.js';

/**
 * WebSocket handler for streaming task execution trace events.
 * Clients subscribe to a task name and receive live trace events
 * as the supervisor writes them to trace.jsonl.
 *
 * Protocol:
 *   Client -> Server: { type: "subscribe", taskName: "Work/task.md" }
 *   Client -> Server: { type: "unsubscribe", taskName: "Work/task.md" }
 *   Server -> Client: { type: "trace_event", taskName: "...", event: {...} }
 *   Server -> Client: { type: "error", message: "..." }
 */

/**
 * TaskStreamManager: tracks active trace tailers and their WebSocket clients.
 * Instantiable for multi-workspace isolation.
 */
export class TaskStreamManager {
  constructor(tasksDir) {
    this._tasksDir = tasksDir;
    /** @type {Map<string, { tailer: TraceTailer, clients: Set<WebSocket> }>} */
    this._activeTailers = new Map();
  }

  get activeTailerCount() {
    return this._activeTailers.size;
  }

  /**
   * Attach this manager to a WebSocket server.
   * @param {import('ws').WebSocketServer} wss
   */
  attach(wss) {
    wss.on('connection', (ws) => {
      const subscriptions = new Set();

      ws.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          ws.send(JSON.stringify({ type: 'error', message: 'Invalid JSON' }));
          return;
        }

        if (msg.type === 'subscribe' && msg.taskName) {
          this._subscribeClient(ws, msg.taskName);
          subscriptions.add(msg.taskName);
        } else if (msg.type === 'unsubscribe' && msg.taskName) {
          this._unsubscribeClient(ws, msg.taskName);
          subscriptions.delete(msg.taskName);
        }
      });

      ws.on('close', () => {
        for (const taskName of subscriptions) {
          this._unsubscribeClient(ws, taskName);
        }
      });

      ws.on('error', (err) => {
        console.error('[TaskStream WS] Client error:', err.message);
        for (const taskName of subscriptions) {
          this._unsubscribeClient(ws, taskName);
        }
      });
    });
  }

  _findTracePath(taskName) {
    const outputDir = getTaskOutputDir(this._tasksDir, taskName);
    if (!fs.existsSync(outputDir)) return null;

    // Check date-stamped subdirs first (recurring tasks)
    try {
      const entries = fs.readdirSync(outputDir, { withFileTypes: true })
        .filter(e => e.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(e.name))
        .sort((a, b) => b.name.localeCompare(a.name));
      for (const entry of entries) {
        const candidate = path.join(outputDir, entry.name, 'trace.jsonl');
        if (fs.existsSync(candidate)) return candidate;
      }
    } catch { /* ignore */ }

    // Check root output dir
    const rootTrace = path.join(outputDir, 'trace.jsonl');
    if (fs.existsSync(rootTrace)) return rootTrace;

    // Return expected path even if it doesn't exist yet (tailer will poll)
    return rootTrace;
  }

  _subscribeClient(ws, taskName) {
    if (!this._activeTailers.has(taskName)) {
      const tracePath = this._findTracePath(taskName);
      if (!tracePath) {
        ws.send(JSON.stringify({ type: 'error', message: `Cannot resolve trace path for ${taskName}` }));
        return;
      }

      const tailer = new TraceTailer(tracePath);
      const entry = { tailer, clients: new Set() };
      this._activeTailers.set(taskName, entry);

      tailer.on('event', (event) => {
        const msg = JSON.stringify({ type: 'trace_event', taskName, event });
        for (const client of entry.clients) {
          if (client.readyState === 1) { // OPEN
            client.send(msg);
          }
        }
      });

      tailer.on('error', (err) => {
        console.error(`[TaskStream] TraceTailer error for ${taskName}: ${err.message}`);
        const errMsg = JSON.stringify({ type: 'error', message: `Trace error: ${err.message}` });
        for (const client of entry.clients) {
          if (client.readyState === 1) client.send(errMsg);
        }
        this._cleanupTailer(taskName);
      });

      tailer.on('timeout', (filePath) => {
        console.log(`[TaskStream] Trace file not found for ${taskName}, cleaning up`);
        const errMsg = JSON.stringify({ type: 'error', message: `Trace file not found for ${taskName}` });
        for (const client of entry.clients) {
          if (client.readyState === 1) client.send(errMsg);
        }
        this._cleanupTailer(taskName);
      });

      tailer.start();
    }

    this._activeTailers.get(taskName).clients.add(ws);
  }

  _cleanupTailer(taskName) {
    const entry = this._activeTailers.get(taskName);
    if (!entry) return;
    entry.tailer.stop();
    this._activeTailers.delete(taskName);
  }

  _unsubscribeClient(ws, taskName) {
    const entry = this._activeTailers.get(taskName);
    if (!entry) return;

    entry.clients.delete(ws);

    // Stop tailer if no clients remain
    if (entry.clients.size === 0) {
      this._cleanupTailer(taskName);
    }
  }
}

// Default instance wrapper -- backwards compatible with existing imports
let defaultManager = null;

/**
 * Set up the task stream WebSocket handler.
 * @param {import('ws').WebSocketServer} wss
 * @param {string} tasksDir
 */
export function setupTaskStreamWebSocket(wss, tasksDir) {
  defaultManager = new TaskStreamManager(tasksDir);
  defaultManager.attach(wss);
}
