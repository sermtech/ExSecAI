/**
 * Task output handling: deliverable verification, failure notifications,
 * result summarization, and result.json writing. Extracted from supervisor.js.
 * Directories and summarization rules are passed in as explicit params so this
 * module never imports from supervisor.js (no circular deps).
 */
import fs from 'fs';
import path from 'path';
import { atomicWrite } from '../core/file-ops.js';

/**
 * F8: Check that declared deliverables exist in the output directory.
 * @param {string} taskContent
 * @param {string} outputDir
 * @returns {{valid: true} | {valid: false, missing: string[]}}
 */
export function checkDeliverables(taskContent, outputDir) {
    const match = taskContent.match(/## Deliverables\s*\n([\s\S]*?)(?=\n##|\n---|\s*$)/);
    if (!match) return { valid: true };
    const lines = match[1].split('\n').map(l => l.trim()).filter(Boolean);
    const missing = [];
    for (const line of lines) {
        // Extract filename from "- `filename.ext`" (backtick-wrapped) or "- filename.ext" (bare)
        const fileMatch = line.match(/^-\s+(?:`([^`]+)`|(\S+\.\w+))/);
        if (fileMatch) {
            const fileName = fileMatch[1] || fileMatch[2];
            const filePath = path.join(outputDir, fileName);
            if (!fs.existsSync(filePath)) missing.push(fileName);
        }
    }
    return missing.length > 0 ? { valid: false, missing } : { valid: true };
}

/**
 * F19: Create a failure notification task for high-priority failures.
 * Deduplicates per task per day.
 * @param {string} taskName
 * @param {string} errorMsg
 * @param {string} tasksDir - TASKS directory path
 */
export function createFailureNotification(taskName, errorMsg, tasksDir) {
    const dateStr = new Date().toISOString().slice(0, 10);
    const sanitized = taskName.replace(/\.md$/, '').replace(/[^a-zA-Z0-9-_]/g, '-').replace(/-+/g, '-');
    const filename = `failure-${sanitized}-${dateStr}.md`;
    const notifPath = path.join(tasksDir, filename);
    if (fs.existsSync(notifPath)) return; // avoid duplicates for same day
    const content = `# Task: Investigate ${taskName} Failure\nStatus: Pending\nPriority: High\n\n## Description\nTask "${taskName}" failed on ${dateStr}.\n\nError: ${errorMsg}\n\nPlease investigate and resolve.\n`;
    fs.writeFileSync(notifPath, content);
    console.log(`[Notification] Created failure notification: ${filename}`);
}

/**
 * Extract a structured summary (findings + metrics) from a task's output dir,
 * driven by summarization rules.
 * @param {string} outputDir
 * @param {object} metadata - { role, taskType }
 * @param {object} rules - loaded summarization rules (default/byRole/byTaskType)
 * @returns {Promise<object>} summary
 */
export async function extractTaskSummary(outputDir, metadata = {}, rules) {
    if (!rules.enabled) return { findings: [], metrics: {} };

    const roleRules = rules.byRole?.[metadata.role] || {};
    const typeRules = rules.byTaskType?.[metadata.taskType] || {};
    const config = { ...rules.default, ...roleRules, ...typeRules };

    const bullets = [];
    const metrics = {};

    if (!fs.existsSync(outputDir)) return { findings: [], metrics: {} };

    const allowedExtensions = ['.md', '.txt', '.json'];
    const files = fs.readdirSync(outputDir)
        .filter(f => allowedExtensions.some(ext => f.toLowerCase().endsWith(ext)));

    for (const file of files) {
        const filePath = path.join(outputDir, file);
        try {
            const content = fs.readFileSync(filePath, 'utf8');

            for (const pattern of config.extractPatterns || []) {
                const regex = new RegExp(`${pattern}\\s*\\n([\\s\\S]*?)(?=\\n##|$)`, 'i');
                const match = content.match(regex);
                if (match) {
                    const section = match[1]
                        .split('\n')
                        .filter(line => line.trim().startsWith('-') || line.trim().startsWith('*'))
                        .slice(0, config.maxBullets)
                        .map(line => line.replace(/^[-*]\s*/, '').trim())
                        .filter(Boolean);
                    bullets.push(...section);
                }
            }
        } catch (e) {
            // Non-critical, continue
        }
    }

    if (config.includeMetrics) {
        const logPath = path.join(outputDir, 'task.log');
        if (fs.existsSync(logPath)) {
            try {
                const logContent = fs.readFileSync(logPath, 'utf8');
                const tokenMatch = logContent.match(/tokens?:\s*(\d+)/i);
                if (tokenMatch) metrics.tokensUsed = parseInt(tokenMatch[1]);

                const filesMatch = logContent.match(/created\s+(\d+)\s+files?/i);
                if (filesMatch) metrics.filesCreated = parseInt(filesMatch[1]);

                const costMatch = logContent.match(/cost:\s*\$?([\d.]+)/i);
                if (costMatch) metrics.costUsd = parseFloat(costMatch[1]);
            } catch (e) {
                // Non-critical
            }
        }
    }

    return {
        findings: bullets.slice(0, config.maxBullets),
        metrics,
        sourceFiles: files,
        extractedAt: new Date().toISOString(),
    };
}

/**
 * Write result.json to the task output directory.
 * @param {string} outputDir
 * @param {object} taskResult
 * @param {(msg: string) => void} log
 */
export function writeTaskResult(outputDir, taskResult, log) {
    try {
        const resultPath = path.join(outputDir, 'result.json');
        atomicWrite(resultPath, JSON.stringify(taskResult, null, 2));
        log(`[${taskResult.task}] Wrote ${taskResult.status === 'Failed' ? 'failure ' : ''}result.json`);
    } catch (e) {
        log(`[Warning] Failed to write result.json: ${e.message}`);
    }
}
