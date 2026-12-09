import fs from 'fs';
import path from 'path';
import { atomicWrite } from '../core/file-ops.js';

/**
 * Save a checkpoint to the task output directory.
 * @param {string} outputDir - Task output directory
 * @param {{ step: number, summary: string, toolsUsed?: string[], elapsedMs?: number }} data
 */
export function saveCheckpoint(outputDir, { step, summary, toolsUsed, elapsedMs }) {
    const checkpointPath = path.join(outputDir, 'checkpoint.json');
    const checkpoint = {
        step,
        summary,
        toolsUsed: toolsUsed || [],
        elapsedMs: elapsedMs || 0,
        savedAt: new Date().toISOString(),
    };
    atomicWrite(checkpointPath, JSON.stringify(checkpoint, null, 2));
    return checkpoint;
}

/**
 * Load a checkpoint from the task output directory.
 * @param {string} outputDir - Task output directory
 * @returns {object|null} Checkpoint data or null if not found
 */
export function loadCheckpoint(outputDir) {
    const checkpointPath = path.join(outputDir, 'checkpoint.json');
    if (!fs.existsSync(checkpointPath)) return null;
    try {
        return JSON.parse(fs.readFileSync(checkpointPath, 'utf8'));
    } catch {
        return null;
    }
}
