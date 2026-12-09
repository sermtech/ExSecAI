/**
 * Priority-aware task queue with configurable concurrency.
 * Uses existing Priority field values: High (0), Medium (1), Low (2).
 * Dequeue always takes the highest-priority (lowest number) waiting task.
 */

const PRIORITY_MAP = { 'High': 0, 'Medium': 1, 'Low': 2 };

/**
 * Convert a priority string to a numeric value.
 * @param {string} priority
 * @returns {number}
 */
export function priorityToNum(priority) {
    return PRIORITY_MAP[priority] ?? 2;
}

export class PriorityTaskQueue {
    /**
     * @param {{ maxConcurrent?: number }} options
     */
    constructor({ maxConcurrent = 3 } = {}) {
        this.maxConcurrent = maxConcurrent;
        /** @type {Array<{ taskName: string, priority: number, enqueueTime: number, fn: Function, resolve: Function }>} */
        this.waiting = [];
        /** @type {Map<string, boolean>} */
        this.active = new Map();
        this.activeCount = 0;
    }

    /**
     * Enqueue a task for execution.
     * @param {string} taskName
     * @param {string} priorityStr - "High" | "Medium" | "Low"
     * @param {Function} fn - Async function to execute
     * @returns {Promise<void>} resolves when the task finishes
     */
    enqueueTask(taskName, priorityStr, fn) {
        const priority = priorityToNum(priorityStr);

        // Deduplicate: skip if already active
        if (this.active.has(taskName)) {
            console.log(`[PriorityQueue] Skipping duplicate: ${taskName} (already active)`);
            return Promise.resolve();
        }

        return new Promise((resolve) => {
            const entry = { taskName, priority, enqueueTime: Date.now(), fn, resolve };

            if (this.activeCount < this.maxConcurrent) {
                this._runTask(entry);
            } else {
                // Insert sorted: lower priority number = higher priority = earlier in array
                let inserted = false;
                for (let i = 0; i < this.waiting.length; i++) {
                    if (priority < this.waiting[i].priority ||
                        (priority === this.waiting[i].priority && entry.enqueueTime < this.waiting[i].enqueueTime)) {
                        this.waiting.splice(i, 0, entry);
                        inserted = true;
                        break;
                    }
                }
                if (!inserted) this.waiting.push(entry);
            }
        });
    }

    /** @private */
    async _runTask(entry) {
        this.activeCount++;
        this.active.set(entry.taskName, true);
        try {
            await entry.fn();
        } catch (err) {
            console.error(`[PriorityQueue] Task ${entry.taskName} error: ${err.message}`);
        } finally {
            this.activeCount--;
            this.active.delete(entry.taskName);
            entry.resolve();
            this._dequeueNext();
        }
    }

    /** @private */
    _dequeueNext() {
        if (this.waiting.length > 0 && this.activeCount < this.maxConcurrent) {
            const next = this.waiting.shift();
            this._runTask(next);
        }
    }

    /**
     * Get queue statistics.
     * @returns {{ active: number, waiting: number, maxConcurrent: number, byPriority: Record<string, number> }}
     */
    getStats() {
        const byPriority = { High: 0, Medium: 0, Low: 0 };
        for (const entry of this.waiting) {
            if (entry.priority === 0) byPriority.High++;
            else if (entry.priority === 1) byPriority.Medium++;
            else byPriority.Low++;
        }
        return {
            active: this.activeCount,
            waiting: this.waiting.length,
            maxConcurrent: this.maxConcurrent,
            byPriority,
        };
    }
}
