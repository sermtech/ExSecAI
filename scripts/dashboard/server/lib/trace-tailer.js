import fs from 'fs';
import { EventEmitter } from 'events';

/**
 * File-based trace tailer that watches a trace.jsonl file and emits
 * parsed events as they are appended. Used to bridge the supervisor
 * process (which writes trace.jsonl) with the dashboard WebSocket
 * (which streams events to the client).
 *
 * Uses fs.watch() + read-from-last-offset pattern.
 */
export class TraceTailer extends EventEmitter {
  /**
   * @param {string} filePath - Path to trace.jsonl
   */
  constructor(filePath) {
    super();
    this.filePath = filePath;
    this.offset = 0;
    this.watcher = null;
    this.active = false;
    this._debounceTimer = null;
    this._pollCount = 0;
    this._maxPollAttempts = 60;
  }

  /**
   * Start tailing the file. Reads existing content first, then watches for changes.
   */
  start() {
    if (this.active) return;
    this.active = true;

    // Read existing content
    this._readNewLines();

    // Watch for changes
    try {
      this.watcher = fs.watch(this.filePath, (eventType) => {
        if (eventType === 'change') {
          // Debounce rapid writes (agent may write multiple lines quickly)
          if (this._debounceTimer) clearTimeout(this._debounceTimer);
          this._debounceTimer = setTimeout(() => this._readNewLines(), 100);
        }
      });
      this.watcher.on('error', (err) => {
        // File may be deleted or moved -- stop gracefully
        this.stop();
      });
    } catch (err) {
      // File may not exist yet -- poll until it does
      this._pollForFile();
    }
  }

  /**
   * Stop tailing.
   */
  stop() {
    this.active = false;
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
    if (this._debounceTimer) {
      clearTimeout(this._debounceTimer);
      this._debounceTimer = null;
    }
    if (this._pollTimer) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
  }

  /** @private */
  _readNewLines() {
    if (!this.active) return;
    try {
      if (!fs.existsSync(this.filePath)) return;

      const stat = fs.statSync(this.filePath);
      if (stat.size <= this.offset) return;

      const fd = fs.openSync(this.filePath, 'r');
      const buf = Buffer.alloc(stat.size - this.offset);
      fs.readSync(fd, buf, 0, buf.length, this.offset);
      fs.closeSync(fd);

      this.offset = stat.size;

      const chunk = buf.toString('utf8');
      const lines = chunk.split('\n').filter(l => l.trim());

      for (const line of lines) {
        try {
          const event = JSON.parse(line);
          this.emit('event', event);
        } catch {
          // Skip malformed lines
        }
      }
    } catch (err) {
      // Non-critical -- file may be in mid-write
    }
  }

  /** @private */
  _pollForFile() {
    if (!this.active) return;
    this._pollCount++;
    if (this._pollCount > this._maxPollAttempts) {
      console.log(`[TraceTailer] Gave up polling for ${this.filePath} after ${this._maxPollAttempts} attempts`);
      this.stop();
      this.emit('timeout', this.filePath);
      return;
    }
    this._pollTimer = setTimeout(() => {
      if (fs.existsSync(this.filePath)) {
        this._pollCount = 0;
        this._readNewLines();
        try {
          this.watcher = fs.watch(this.filePath, (eventType) => {
            if (eventType === 'change') {
              if (this._debounceTimer) clearTimeout(this._debounceTimer);
              this._debounceTimer = setTimeout(() => this._readNewLines(), 100);
            }
          });
        } catch {
          this._pollForFile();
        }
      } else {
        this._pollForFile();
      }
    }, 1000);
  }
}
