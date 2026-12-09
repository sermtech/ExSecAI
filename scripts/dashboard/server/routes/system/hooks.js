/**
 * Webhook Hooks subsystem -- /hooks/* routes.
 * Bearer-token auth (own middleware, independent of dashboard Basic Auth).
 * Three endpoint types: wake, agent, custom mappings + config CRUD.
 */
import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { updateFieldInContent } from '../../../../core/parse-task.js';
import { atomicWrite } from '../../../../core/file-ops.js';
import { withErrorHandler, handleServiceError } from '../../lib/route-helpers.js';
import { HookService, HookError } from '../../lib/hook-service.js';
import { TaskService } from '../../lib/task-service.js';
import { spawnSupervisorForTask } from '../../lib/task-trigger.js';
import { resolveTaskPath } from '../../../../core/task-scanner.js';

/**
 * @param {string} projectRoot
 * @param {string} tasksDir
 * @param {string} configDir
 * @param {string} memoryDir
 * @returns {import('express').Router}
 */
export default function hooksRouter(projectRoot, tasksDir, configDir, memoryDir) {
  const router = Router();
  const hookService = new HookService(tasksDir, configDir, memoryDir, projectRoot);
  const taskService = new TaskService(tasksDir, configDir);

  // -----------------------------------------------------------------------
  // Middleware: localhost check (same logic as server/index.js)
  // -----------------------------------------------------------------------
  function isLocalhost(ip) {
    return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  }

  // -----------------------------------------------------------------------
  // Middleware: bearer-token auth
  // -----------------------------------------------------------------------
  function hooksAuth(req, res, next) {
    const config = req.hooksConfig;

    // Reject disabled hooks or empty token
    if (!config.enabled || !config.token) {
      return res.status(503).json({ error: 'Hooks are disabled or token not configured' });
    }

    // Localhost bypass (same as dashboard)
    const ip = req.ip || req.socket?.remoteAddress || req.connection?.remoteAddress;
    if (isLocalhost(ip)) return next();

    // Reject token in query string (security best practice)
    if (req.query.token) {
      return res.status(400).json({ error: 'Token via query string not allowed' });
    }

    // Check Authorization: Bearer <token> or x-hooks-token header
    let providedToken = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      providedToken = authHeader.slice(7);
    } else if (req.headers['x-hooks-token']) {
      providedToken = req.headers['x-hooks-token'];
    }

    if (!providedToken) {
      return res.status(401).json({ error: 'Invalid or missing token' });
    }

    // Timing-safe comparison to prevent brute-force via timing attacks
    const tokenBuf = Buffer.from(config.token);
    const providedBuf = Buffer.from(providedToken);
    if (tokenBuf.length !== providedBuf.length || !crypto.timingSafeEqual(tokenBuf, providedBuf)) {
      return res.status(401).json({ error: 'Invalid or missing token' });
    }

    next();
  }

  // -----------------------------------------------------------------------
  // Middleware: in-memory rate limiter
  // -----------------------------------------------------------------------
  const rateLimitBuckets = new Map(); // Map<ip, { count, resetAt }>

  // Prune stale rate-limit buckets every 5 minutes to prevent unbounded growth
  setInterval(() => {
    const now = Date.now();
    for (const [ip, bucket] of rateLimitBuckets) {
      if (now >= bucket.resetAt) rateLimitBuckets.delete(ip);
    }
  }, 5 * 60_000).unref();

  function rateLimiter(req, res, next) {
    const limit = req.hooksConfig.rateLimitPerMinute || 60;
    const ip = req.ip || req.socket?.remoteAddress || '0.0.0.0';
    const now = Date.now();

    let bucket = rateLimitBuckets.get(ip);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + 60_000 };
      rateLimitBuckets.set(ip, bucket);
    }

    bucket.count++;
    if (bucket.count > limit) {
      const retryAfter = Math.ceil((bucket.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({ error: 'Rate limit exceeded', retryAfter });
    }

    next();
  }

  // Cache config per-request to avoid redundant disk reads across middleware/handler
  router.use((req, _res, next) => {
    req.hooksConfig = hookService.readConfig();
    next();
  });

  // Apply auth + rate limiter to all hook routes
  router.use(hooksAuth);
  router.use(rateLimiter);

  // -----------------------------------------------------------------------
  // Helper: broadcast hook event via WebSocket
  // -----------------------------------------------------------------------
  function broadcast(req, msg) {
    const fn = req.app.locals.broadcastToTaskStream;
    if (fn) {
      try { fn(JSON.stringify(msg)); } catch { /* ignore */ }
    }
  }

  // -----------------------------------------------------------------------
  // Helper: optional notification
  // -----------------------------------------------------------------------
  function notifyIfConfigured(req, hookType, summary) {
    const config = req.hooksConfig;
    if (!config.defaults?.notifyOnFire) return;
    const ns = req.app.locals.notificationService;
    if (!ns) return;
    try {
      ns.send(`[Hook:${hookType}] ${summary}`);
    } catch (err) {
      console.error('[Hooks] Notification failed:', err.message);
    }
  }

  // -----------------------------------------------------------------------
  // GET /hooks/config -- return current config (token masked)
  // -----------------------------------------------------------------------
  router.get('/config', withErrorHandler('get hooks config', (req, res) => {
    const config = hookService.readConfig();
    const safe = { ...config, token: config.token ? '***' : '' };
    res.json(safe);
  }));

  // -----------------------------------------------------------------------
  // PUT /hooks/config -- update config
  // -----------------------------------------------------------------------
  router.put('/config', withErrorHandler('update hooks config', (req, res) => {
    const current = hookService.readConfig();
    const body = req.body;

    if (body.enabled !== undefined) current.enabled = !!body.enabled;
    if (body.rateLimitPerMinute !== undefined) current.rateLimitPerMinute = Math.max(1, Number(body.rateLimitPerMinute) || 60);
    if (body.allowedAgentIds !== undefined) current.allowedAgentIds = Array.isArray(body.allowedAgentIds) ? body.allowedAgentIds : [];
    if (body.mappings !== undefined && typeof body.mappings === 'object') {
      // Validate mapping values to prevent path traversal in stored config
      for (const [key, mapping] of Object.entries(body.mappings)) {
        if (mapping.taskName && (mapping.taskName.includes('..') || path.isAbsolute(mapping.taskName))) {
          return res.status(400).json({ error: `Invalid taskName in mapping "${key}": path traversal not allowed` });
        }
      }
      current.mappings = body.mappings;
    }
    if (body.defaults !== undefined && typeof body.defaults === 'object') {
      current.defaults = { ...current.defaults, ...body.defaults };
    }
    // Token update: only if provided and not the mask value
    if (body.token !== undefined && body.token !== '***') {
      current.token = body.token;
    }

    hookService.writeConfig(current);
    const safe = { ...current, token: current.token ? '***' : '' };
    res.json({ ok: true, config: safe });
  }));

  // -----------------------------------------------------------------------
  // POST /hooks/wake -- wake heartbeat or queue message
  // -----------------------------------------------------------------------
  router.post('/wake', withErrorHandler('hook wake', async (req, res) => {
    const { text, mode = 'now' } = req.body;

    if (!text || typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({ error: 'text is required and must be a non-empty string' });
    }

    if (mode === 'next-heartbeat') {
      hookService.appendWakeQueue(text.trim());
      hookService.logHookEvent('wake', { mode, text: text.trim() });
      broadcast(req, { type: 'hook_fired', hookType: 'wake', mode: 'next-heartbeat' });
      notifyIfConfigured(req, 'wake', `Queued: ${text.trim().slice(0, 80)}`);
      return res.json({ ok: true, mode: 'next-heartbeat', queued: true });
    }

    // mode === "now" (default)
    const heartbeatPath = resolveTaskPath(tasksDir, 'SELF/heartbeat.md');
    if (!fs.existsSync(heartbeatPath)) {
      return res.status(404).json({ error: 'Heartbeat task file not found' });
    }

    let content = fs.readFileSync(heartbeatPath, 'utf8');
    const currentStatus = content.match(/^Status:\s*(.+)$/mi)?.[1]?.trim();
    if (currentStatus === 'In Progress') {
      return res.status(409).json({ error: 'Heartbeat is already In Progress' });
    }

    hookService.appendWakeQueue(text.trim());

    content = updateFieldInContent(content, 'Status', 'Pending');
    atomicWrite(heartbeatPath, content);

    try {
      spawnSupervisorForTask('SELF/heartbeat.md', projectRoot);
    } catch (err) {
      console.error('[Hooks] Failed to spawn supervisor for heartbeat:', err.message);
      return res.status(500).json({ error: 'Failed to spawn supervisor' });
    }

    hookService.logHookEvent('wake', { mode: 'now', text: text.trim() });
    broadcast(req, { type: 'hook_fired', hookType: 'wake', mode: 'now' });
    notifyIfConfigured(req, 'wake', `Now: ${text.trim().slice(0, 80)}`);

    res.json({ ok: true, mode: 'now' });
  }));

  // -----------------------------------------------------------------------
  // POST /hooks/agent -- create task or route to channel
  // -----------------------------------------------------------------------
  router.post('/agent', withErrorHandler('hook agent', async (req, res) => {
    const { message, name, agentId, channel, model, priority, project } = req.body;

    if (!message || typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'message is required and must be a non-empty string' });
    }

    // Validate agentId if provided
    if (agentId) {
      try {
        hookService.resolveAgentId(agentId);
      } catch (err) {
        return handleServiceError(res, err);
      }
    }

    const config = hookService.readConfig();
    const defaults = config.defaults || {};

    // Route via channel (fire-and-forget)
    if (channel) {
      const channelRouter = req.app.locals.channelRouter;
      if (!channelRouter) {
        return res.status(500).json({ error: 'Channel router not available' });
      }
      try {
        await channelRouter.prompt(channel, message.trim());
      } catch (err) {
        console.error(`[Hooks] Channel prompt failed for "${channel}":`, err.message);
      }

      hookService.logHookEvent('agent', { delivery: 'channel', channel, agentId });
      broadcast(req, { type: 'hook_fired', hookType: 'agent', delivery: 'channel', channel });
      notifyIfConfigured(req, 'agent', `Channel: ${channel}`);

      return res.status(202).json({ ok: true, accepted: true, delivery: 'channel', channel });
    }

    // Create task file
    const rand4 = crypto.randomBytes(2).toString('hex');
    const taskFileName = name || `hook-agent-${Date.now()}-${rand4}.md`;
    const taskContent = hookService.buildTaskContent(
      message.trim(),
      agentId,
      model,
      priority
    );

    const targetProject = project || defaults.project || 'GENERAL';

    let created;
    try {
      created = taskService.createTask(taskFileName, taskContent, targetProject);
    } catch (err) {
      return handleServiceError(res, err);
    }

    try {
      spawnSupervisorForTask(created.name, projectRoot);
    } catch (err) {
      console.error('[Hooks] Failed to spawn supervisor for agent task:', err.message);
      // Task was created, just supervisor failed -- still report accepted
    }

    hookService.logHookEvent('agent', { delivery: 'task', taskName: created.name, agentId });
    broadcast(req, { type: 'hook_fired', hookType: 'agent', delivery: 'task', taskName: created.name });
    notifyIfConfigured(req, 'agent', `Task: ${created.name}`);

    res.status(202).json({ ok: true, accepted: true, delivery: 'task', taskName: created.name });
  }));

  // -----------------------------------------------------------------------
  // POST /hooks/:name -- custom mappings
  // -----------------------------------------------------------------------
  router.post('/:name', withErrorHandler('hook mapping', async (req, res) => {
    const { name } = req.params;

    // Avoid matching config route
    if (name === 'config' || name === 'wake' || name === 'agent') {
      return res.status(404).json({ error: `Hook "${name}" not found` });
    }

    const mapping = hookService.getMapping(name);
    if (!mapping) {
      return res.status(404).json({ error: `Hook "${name}" not found` });
    }

    if (mapping.type === 'task') {
      // Trigger an existing named task
      const taskPath = resolveTaskPath(tasksDir, mapping.taskName);
      if (!fs.existsSync(taskPath)) {
        return res.status(404).json({ error: `Mapped task "${mapping.taskName}" not found` });
      }

      let content = fs.readFileSync(taskPath, 'utf8');
      const currentStatus = content.match(/^Status:\s*(.+)$/mi)?.[1]?.trim();
      if (currentStatus === 'In Progress') {
        return res.status(409).json({ error: `Task "${mapping.taskName}" is already In Progress` });
      }

      content = updateFieldInContent(content, 'Status', 'Pending');
      atomicWrite(taskPath, content);

      try {
        spawnSupervisorForTask(mapping.taskName, projectRoot);
      } catch (err) {
        console.error(`[Hooks] Failed to spawn supervisor for mapping "${name}":`, err.message);
        return res.status(500).json({ error: 'Failed to spawn supervisor' });
      }

      hookService.logHookEvent('mapping', { hookName: name, type: 'task', taskName: mapping.taskName });
      broadcast(req, { type: 'hook_fired', hookType: 'mapping', hookName: name, taskName: mapping.taskName });
      notifyIfConfigured(req, 'mapping', `Task: ${mapping.taskName}`);

      return res.json({ ok: true, hook: name, type: 'task', taskName: mapping.taskName });
    }

    if (mapping.type === 'agent') {
      // Delegate to agent logic (same as /hooks/agent)
      const message = req.body.message || JSON.stringify(req.body);
      const agentId = mapping.agentId;
      const channel = mapping.channel;

      if (agentId) {
        try {
          hookService.resolveAgentId(agentId);
        } catch (err) {
          return handleServiceError(res, err);
        }
      }

      if (channel) {
        const channelRouter = req.app.locals.channelRouter;
        if (channelRouter) {
          try { await channelRouter.prompt(channel, message); } catch { /* ignore */ }
        }

        hookService.logHookEvent('mapping', { hookName: name, type: 'agent', delivery: 'channel', channel });
        broadcast(req, { type: 'hook_fired', hookType: 'mapping', hookName: name, delivery: 'channel', channel });
        notifyIfConfigured(req, 'mapping', `Channel: ${channel}`);

        return res.status(202).json({ ok: true, hook: name, type: 'agent', delivery: 'channel', channel });
      }

      // Create task
      const rand4 = crypto.randomBytes(2).toString('hex');
      const taskFileName = `hook-${name}-${Date.now()}-${rand4}.md`;
      const config = hookService.readConfig();
      const defaults = config.defaults || {};
      const taskContent = hookService.buildTaskContent(
        message,
        agentId,
        mapping.model,
        mapping.priority
      );

      let created;
      try {
        created = taskService.createTask(taskFileName, taskContent, mapping.project || defaults.project || 'GENERAL');
      } catch (err) {
        return handleServiceError(res, err);
      }

      try {
        spawnSupervisorForTask(created.name, projectRoot);
      } catch (err) {
        console.error(`[Hooks] Failed to spawn supervisor for mapping "${name}":`, err.message);
      }

      hookService.logHookEvent('mapping', { hookName: name, type: 'agent', delivery: 'task', taskName: created.name });
      broadcast(req, { type: 'hook_fired', hookType: 'mapping', hookName: name, delivery: 'task', taskName: created.name });
      notifyIfConfigured(req, 'mapping', `Task: ${created.name}`);

      return res.status(202).json({ ok: true, hook: name, type: 'agent', delivery: 'task', taskName: created.name });
    }

    return res.status(400).json({ error: `Unknown mapping type "${mapping.type}"` });
  }));

  return router;
}
