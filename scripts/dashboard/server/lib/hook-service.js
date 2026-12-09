/**
 * HookService -- business logic for the webhook hooks subsystem.
 * Handles config, validation, audit logging, and task content generation.
 */
import fs from 'fs';
import path from 'path';
import { readJsonFile, atomicWrite } from '../../../core/file-ops.js';
import { appendJsonl } from '../../../core/jsonl.js';
import { ServiceError } from '../../../core/service-error.js';
import { agentFile } from '../../../core/agent-pack.js';
import { slugProblem } from '../../../core/agent-pack-validate.js';

const DEFAULT_CONFIG = {
  enabled: false,
  token: '',
  rateLimitPerMinute: 60,
  allowedAgentIds: [],
  mappings: {},
  defaults: {
    project: 'GENERAL',
    agent: 'secretary',
    timeoutMinutes: 30,
    notifyOnFire: false,
  },
};

export class HookError extends ServiceError {}

export class HookService {
  /**
   * @param {string} tasksDir - Absolute path to TASKS directory
   * @param {string} configDir - Absolute path to CONFIG directory
   * @param {string} memoryDir - Absolute path to MEMORY directory
   * @param {string} projectRoot - Project root directory
   */
  constructor(tasksDir, configDir, memoryDir, projectRoot) {
    this.tasksDir = tasksDir;
    this.configDir = configDir;
    this.memoryDir = memoryDir;
    this.projectRoot = projectRoot;
    this._configPath = path.join(configDir, 'hooks-config.json');
    this._wakeQueuePath = path.join(configDir, 'hooks-wake-queue.json');
    this._eventsPath = path.join(memoryDir, 'events.jsonl');
    this._agentsDir = path.join(projectRoot, 'AGENTS');
  }

  /**
   * Read hooks config, merging with defaults. Auto-creates file if missing.
   * @returns {object}
   */
  readConfig() {
    const stored = readJsonFile(this._configPath, null);
    if (stored === null) {
      // Auto-create config with safe defaults
      atomicWrite(this._configPath, JSON.stringify(DEFAULT_CONFIG, null, 2));
      return { ...DEFAULT_CONFIG };
    }
    return { ...DEFAULT_CONFIG, ...stored, defaults: { ...DEFAULT_CONFIG.defaults, ...(stored.defaults || {}) } };
  }

  /**
   * Write hooks config atomically.
   * @param {object} config
   */
  writeConfig(config) {
    atomicWrite(this._configPath, JSON.stringify(config, null, 2));
  }

  /**
   * Validate a bearer token against config.
   * @param {string} providedToken
   * @returns {boolean}
   */
  validateToken(providedToken) {
    const config = this.readConfig();
    return config.token && config.token === providedToken;
  }

  /**
   * Check if hooks are enabled.
   * @returns {boolean}
   */
  isEnabled() {
    const config = this.readConfig();
    return config.enabled === true;
  }

  /**
   * Get a named custom mapping from config.
   * @param {string} name
   * @returns {object|null}
   */
  getMapping(name) {
    const config = this.readConfig();
    return (config.mappings && config.mappings[name]) || null;
  }

  /**
   * Append an entry to the wake queue.
   * @param {string} text
   */
  appendWakeQueue(text) {
    const queue = readJsonFile(this._wakeQueuePath, []);
    queue.push({ text, ts: new Date().toISOString() });
    atomicWrite(this._wakeQueuePath, JSON.stringify(queue, null, 2));
  }

  /**
   * Log a hook event to MEMORY/events.jsonl.
   * @param {string} hookType - "wake" | "agent" | "mapping"
   * @param {object} details
   */
  logHookEvent(hookType, details) {
    const entry = {
      type: 'hook',
      hookType,
      ts: new Date().toISOString(),
      ...details,
    };
    try {
      appendJsonl(this._eventsPath, entry);
    } catch (err) {
      console.error('[HookService] Failed to log event:', err.message);
    }
  }

  /**
   * Build task markdown content for an agent hook request.
   * @param {string} message
   * @param {string} [agentId]
   * @param {string} [model]
   * @param {string} [priority]
   * @returns {string}
   */
  buildTaskContent(message, agentId, model, priority) {
    const config = this.readConfig();
    const defaults = config.defaults || DEFAULT_CONFIG.defaults;
    const lines = [
      '# Task: Hook Agent Request',
      '',
      `Status: Pending`,
      `Priority: ${priority || 'Medium'}`,
      `Agent: ${agentId || defaults.agent}`,
    ];
    if (model) lines.push(`Model: ${model}`);
    if (defaults.timeoutMinutes) lines.push(`Timeout: ${defaults.timeoutMinutes}`);
    lines.push('', '## Instructions', '', message);
    return lines.join('\n');
  }

  /**
   * Validate an agent ID against allowedAgentIds and AGENTS/ directory.
   * @param {string} agentId
   * @throws {HookError} 403 if not in allowedAgentIds, 404 if .md file missing
   */
  resolveAgentId(agentId) {
    const config = this.readConfig();
    const allowed = config.allowedAgentIds || [];

    // If allowedAgentIds is non-empty, enforce whitelist
    if (allowed.length > 0 && !allowed.includes(agentId)) {
      throw new HookError(`Agent "${agentId}" is not in the allowed list`, 403);
    }

    // Check that the agent pack's agent.md exists (a name that is not a pack name cannot)
    if (slugProblem(agentId) || !fs.existsSync(agentFile(this._agentsDir, agentId))) {
      throw new HookError(`Agent "${agentId}" not found`, 404);
    }
  }
}
