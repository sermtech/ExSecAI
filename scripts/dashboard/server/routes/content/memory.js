import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { atomicWrite, readAdvancedSettings } from '../../../../core/file-ops.js';
import { DEFAULT_SETTINGS } from '../../../../core/default-settings.js';
import { isPlainSegment, isSafeFileName } from '../../../../core/expert-profile.js';
import { getSharedMemoryIndex, getSharedMemoryIndexManager } from '../../lib/memory-index-singleton.js';
import { bootstrapAgentSession } from '../../lib/agent-bootstrap.js';
import { withErrorHandler } from '../../lib/route-helpers.js';
import { MemoryCallTimeoutError, MemoryHostExitedError, MemoryProxyClosedError } from '../../../../core/memory-index-proxy.js';

/**
 * One-shot LLM text completion through the project's configured model tier.
 * Mirrors AiExpandService.expand's session lifecycle but returns plain text.
 * Routes via resolveDefaultModel (no direct Anthropic SDK, no API key, no hardcoded model).
 * @param {string} projectRoot
 * @param {string} prompt
 * @returns {Promise<string>}
 */
async function completeText(projectRoot, prompt) {
  const { session } = await bootstrapAgentSession(projectRoot, {
    sessionMode: 'create',
    logPrefix: '[memory-graph-ai]',
  });
  let text = '';
  const unsubscribe = session.subscribe((event) => {
    if (event.type === 'message_update' && event.assistantMessageEvent) {
      const ame = event.assistantMessageEvent;
      if (ame.type === 'text_delta') {
        text += (ame.delta || '');
      }
    }
  });
  try {
    await session.prompt(prompt);
  } finally {
    unsubscribe();
  }
  return text.trim();
}

function getFileType(name) {
  if (name.endsWith('.json')) return 'json';
  if (name.endsWith('.jsonl')) return 'jsonl';
  if (name.endsWith('.csv')) return 'csv';
  return 'markdown';
}

/**
 * withErrorHandler for routes that call the memory index. In the dashboard the
 * index is a forked host behind a proxy with per-call deadlines (READ 10 s), so
 * a call can fail because the host is BUSY (a sync, a long graph computation) or
 * GONE -- both 503 with a `code` and the proxy's own message, never a bare 500
 * (LIBB-04). Any other failure is a 500 that carries its reason.
 * @param {string} action
 * @param {(req: import('express').Request, res: import('express').Response) => any} fn
 * @returns {import('express').RequestHandler}
 */
function memoryRoute(action, fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof MemoryCallTimeoutError) {
        return res.status(503).json({
          code: 'memory_busy',
          error: `The memory index is busy (${err.message}): a sync or a long graph computation may be running. Try again shortly.`,
        });
      }
      if (err instanceof MemoryHostExitedError || err instanceof MemoryProxyClosedError) {
        return res.status(503).json({ code: 'memory_unavailable', error: `The memory index is not available: ${err.message}` });
      }
      console.error(`[Route] Failed to ${action}:`, err.message);
      res.status(500).json({ error: `Failed to ${action}: ${err.message}` });
    }
  };
}

/**
 * @param {string} memoryDir
 * @param {{ getMemoryIndex?: (projectRoot: string) => any }} [deps] the index
 *   accessor; defaults to the shared singleton (tests inject a fake).
 */
export default function memoryRouter(memoryDir, { getMemoryIndex = getSharedMemoryIndex } = {}) {
  const router = Router();

  const resolvedMemoryDir = path.resolve(memoryDir);
  const projectRoot = path.resolve(memoryDir, '..');

  /** Shorthand: get the shared MemoryIndex singleton. */
  function getMemIdx() {
    return getMemoryIndex(projectRoot);
  }

  /** Resolve the recency half-life (days) from advanced-settings, falling
   *  back to the shipped default. Threaded into graphSearch ranking. */
  function getHalflifeDays() {
    try {
      const s = readAdvancedSettings(projectRoot);
      const v = s && s.memory_recency_halflife_days;
      if (typeof v === 'number' && v > 0) return v;
    } catch { /* use default */ }
    return DEFAULT_SETTINGS.memory_recency_halflife_days;
  }

  /** Parse the include_superseded query flag (default off). */
  function wantsSuperseded(req) {
    const v = req.query.include_superseded;
    return v === 'true' || v === '1' || v === true;
  }

  function assertContained(filePath) {
    if (!path.resolve(filePath).startsWith(resolvedMemoryDir + path.sep)) {
      throw new Error('Path traversal blocked');
    }
  }

  const STATIC_FILES = [
    // Core
    'core.md',
    'SOUL.md',
    'knowledge/learnings.md',
    'knowledge/personal/learnings.md',
    'APP-MAP.md',
    'contacts.csv',
    // Operational
    'subagent-registry.json',
    'daily_cost.json',
    'events.jsonl',
  ];

  function getAllowedFiles() {
    const allowed = [...STATIC_FILES];
    // Discover daily summary files dynamically
    const dailyDir = path.join(memoryDir, 'daily');
    if (fs.existsSync(dailyDir)) {
      fs.readdirSync(dailyDir)
        .filter(f => f.endsWith('.md') && f !== '.gitkeep')
        .sort((a, b) => b.localeCompare(a)) // newest first
        .forEach(f => allowed.push(`daily/${f}`));
    }
    // Discover evolution files dynamically
    const evolutionDir = path.join(memoryDir, 'evolution');
    if (fs.existsSync(evolutionDir)) {
      fs.readdirSync(evolutionDir)
        .filter(f => f.endsWith('.md') && f !== '.gitkeep')
        .sort((a, b) => b.localeCompare(a))
        .forEach(f => allowed.push(`evolution/${f}`));
    }
    return allowed;
  }

  const knowledgeDir = path.join(memoryDir, 'knowledge');

  /**
   * Is `file` a knowledge-domain file -- `knowledge/<domain>/<name>`, exactly
   * three plain segments?
   *
   * READS ONLY. This predicate widens the GET gate; `getAllowedFiles()` above
   * stays exactly as it was because PUT consults it, and widening the shared
   * list would make every knowledge file web-writable.
   *
   * Two rules, both shared with the resolver so neither can drift:
   * `isPlainSegment` for the DOMAIN, which is a folder name we control, and
   * `isSafeFileName` for the FILE, which is not. Applying the folder rule to
   * filenames made 223 of the live root's 431 knowledge files unreadable --
   * real ones carry spaces, apostrophes and parentheses. Both still refuse
   * separators, `..` and `:` (an NTFS alternate data stream).
   */
  function isKnowledgeFile(file) {
    const parts = file.split('/');
    return parts.length === 3 && parts[0] === 'knowledge'
      && isPlainSegment(parts[1]) && isSafeFileName(parts[2]);
  }

  /** Files a GET may serve: the shared list PLUS knowledge-domain files. */
  function isReadable(file) {
    return getAllowedFiles().includes(file) || isKnowledgeFile(file);
  }

  // GET /api/memory - list available memory files
  router.get('/', withErrorHandler('list memory files', (req, res) => {
    const allowed = getAllowedFiles();
    const files = allowed
      .filter(f => fs.existsSync(path.join(memoryDir, f)))
      .map(f => {
        const content = fs.readFileSync(path.join(memoryDir, f), 'utf8');
        return { name: f, type: getFileType(f), content };
      });
    res.json(files);
  }));

  // --- Memory index sync control (MUST come before /:file(*) wildcard) ---
  // POST /api/memory/sync -- trigger one synchronous sync run on demand.
  // Used by the "Sync now" button when memory_index.auto_sync is 'off'.
  router.post('/sync', withErrorHandler('trigger memory sync', async (req, res) => {
    const memIdx = getMemIdx();
    const t0 = Date.now();
    await memIdx.sync();
    const elapsedMs = Date.now() - t0;
    res.json({
      ok: true,
      elapsedMs,
      // The hash cache lives in the memory host process; its size rides on every reply.
      filesIndexed: memIdx.status().filesIndexed,
    });
  }));

  // GET /api/memory/sync/status -- current state of the memory index +
  // watcher, used by the dashboard UI to show "stale" / "syncing" / "off".
  router.get('/sync/status', withErrorHandler('get memory sync status', (req, res) => {
    const mgr = getSharedMemoryIndexManager(projectRoot);
    res.json(mgr.getStatus());
  }));

  // POST /api/memory/sync/toggle { enabled: boolean }
  // Persist memory_index.auto_sync to CONFIG/advanced-settings.json AND
  // start/stop the live watcher in this process. Survives server restart
  // because the on-boot getOrCreate() reads the same setting.
  router.post('/sync/toggle', withErrorHandler('toggle memory auto-sync', async (req, res) => {
    // Strict coercion: require explicit boolean true or string 'true'.
    // Plain truthy coercion would treat the string 'false' as enabled.
    const raw = req.body && req.body.enabled;
    const enabled = raw === true || raw === 'true';
    const configPath = path.join(projectRoot, 'CONFIG', 'advanced-settings.json');
    let config = {};
    try { config = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch { /* missing file is fine */ }
    if (!config.memory_index || typeof config.memory_index !== 'object') {
      config.memory_index = {};
    }
    config.memory_index.auto_sync = enabled ? 'on' : 'off';
    if (!fs.existsSync(path.dirname(configPath))) {
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
    }
    atomicWrite(configPath, JSON.stringify(config, null, 2) + '\n');

    const mgr = getSharedMemoryIndexManager(projectRoot);
    if (enabled) {
      await mgr.enableWatcher();
    } else {
      mgr.disableWatcher();
    }
    res.json({ ok: true, autoSyncEnabled: enabled, status: mgr.getStatus() });
  }));

  // --- Knowledge Graph & Search routes (MUST come before /:file(*) wildcard) ---

  // GET /api/memory/search -- expose MemoryIndex.search() (was previously missing!)
  router.get('/search', memoryRoute('search memory', async (req, res) => {
    const { query, max_results } = req.query;
    if (!query) return res.status(400).json({ error: 'query parameter required' });
    const results = await getMemIdx().search(query, Number(max_results) || 6);
    res.json({ results });
  }));

  // GET /api/memory/graph/search -- knowledge graph search
  router.get('/graph/search', memoryRoute('graph search', async (req, res) => {
    const { query, mode, max_results } = req.query;
    if (!query) return res.status(400).json({ error: 'query parameter required' });
    const result = await getMemIdx().graphSearch(query, {
      mode: mode || 'hybrid',
      maxResults: Number(max_results) || 10,
      hops: 2,
      includeSuperseded: wantsSuperseded(req),
      halflifeDays: getHalflifeDays(),
      // Optional time-travel: ?asOf=<ISO> returns edges valid at that moment.
      // Omitted => undefined => now => identical to pre-temporal behavior.
      asOf: req.query.asOf || undefined,
    });
    res.json(result);
  }));

  // GET /api/memory/graph/entity/:id -- single entity with neighbors
  router.get('/graph/entity/:id', memoryRoute('get graph entity', async (req, res) => {
    const entity = await getMemIdx().getEntity(req.params.id);
    if (!entity) return res.status(404).json({ error: 'Entity not found' });
    res.json(entity);
  }));

  // GET /api/memory/graph/path -- shortest path between entities
  router.get('/graph/path', memoryRoute('find graph path', async (req, res) => {
    const { from, to } = req.query;
    if (!from || !to) return res.status(400).json({ error: 'from and to parameters required' });
    const pathResult = await getMemIdx().findPath(from, to);
    if (!pathResult) return res.status(404).json({ error: 'No path found' });
    res.json(pathResult);
  }));

  // GET /api/memory/graph/stats -- graph statistics
  router.get('/graph/stats', memoryRoute('get graph stats', async (req, res) => {
    const stats = await getMemIdx().getGraphStats();
    res.json(stats);
  }));

  // GET /api/memory/graph/full -- full graph dump for visualization.
  // Superseded entities remain in the dump (tagged `superseded: true` so the UI
  // dims them) unless include_superseded=false explicitly excludes them.
  router.get('/graph/full', memoryRoute('get full graph', async (req, res) => {
    const minMentionCount = Number(req.query.min_mention_count) || 0;
    const memIdx = getMemIdx();
    const graph = await memIdx.getFullGraph({ minMentionCount });
    const supersededIds = await memIdx._supersededEntityIds();
    if (supersededIds.size > 0 && Array.isArray(graph.nodes)) {
      const showSuperseded = req.query.include_superseded !== 'false';
      graph.nodes = graph.nodes
        .filter((n) => showSuperseded || !supersededIds.has(n.id))
        .map((n) => (supersededIds.has(n.id) ? { ...n, superseded: true } : n));
    }
    res.json(graph);
  }));

  // GET /api/memory/graph/entity/:id/impact -- blast radius analysis for an entity
  router.get('/graph/entity/:id/impact', memoryRoute('entity impact', async (req, res) => {
    const result = await getMemIdx().getEntityImpact(req.params.id);
    res.json(result);
  }));

  // GET /api/memory/graph/analysis -- community detection + structural gap analysis
  router.get('/graph/analysis', memoryRoute('analyze graph', async (req, res) => {
    const result = await getMemIdx().analyzeGraph();
    res.json(result);
  }));

  // POST /api/memory/graph/enrich -- trigger enrichment
  router.post('/graph/enrich', memoryRoute('enrich graph', async (req, res) => {
    const { file, all } = req.body || {};
    const memIdx = getMemIdx();
    if (file) {
      if (file.includes('..')) return res.status(403).json({ error: 'Path traversal not allowed' });
      const filePath = path.join(memoryDir, file);
      try { assertContained(filePath); } catch { return res.status(403).json({ error: 'Path not allowed' }); }
      return res.json(await memIdx.enrichDocument(file));
    }
    if (all) return res.json(await memIdx.enrichAll());
    res.status(400).json({ error: 'Specify file or all:true' });
  }));

  // PUT /api/memory/graph/entity/:id -- update entity fields
  router.put('/graph/entity/:id', memoryRoute('update graph entity', async (req, res) => {
    const { entity_name, entity_type, description, mention_count } = req.body || {};
    if (entity_name === undefined && entity_type === undefined && description === undefined && mention_count === undefined) {
      return res.status(400).json({ error: 'At least one field required: entity_name, entity_type, description, mention_count' });
    }
    const updates = {};
    if (entity_name !== undefined) updates.entity_name = entity_name;
    if (entity_type !== undefined) updates.entity_type = entity_type;
    if (description !== undefined) updates.description = description;
    if (mention_count !== undefined) updates.mention_count = Number(mention_count);
    const result = await getMemIdx().updateEntity(req.params.id, updates);
    if (!result.ok) return res.status(404).json(result);
    res.json(result);
  }));

  // POST /api/memory/graph/entity/:id/supersede -- mark an entity as replaced.
  // Body: { byEntityId?: string }. Superseded entities are hidden from default
  // graph search / auto-inject but stay in the full-graph dump (dimmed).
  router.post('/graph/entity/:id/supersede', memoryRoute('supersede graph entity', async (req, res) => {
    const byEntityId = (req.body && req.body.byEntityId) || '';
    try {
      const result = await getMemIdx().supersedeEntity(req.params.id, { byEntityId });
      res.json(result);
    } catch (e) {
      const msg = e && e.message ? e.message : 'Supersede failed';
      // Fail fast: unknown entity/replacement -> 404, other issues -> 400.
      if (/not found/i.test(msg)) return res.status(404).json({ ok: false, error: msg });
      return res.status(400).json({ ok: false, error: msg });
    }
  }));

  // DELETE /api/memory/graph/entity/:id -- delete entity + cascade edges
  router.delete('/graph/entity/:id', memoryRoute('delete graph entity', async (req, res) => {
    const result = await getMemIdx().deleteEntity(req.params.id);
    if (!result.ok) return res.status(404).json(result);
    res.json(result);
  }));

  // POST /api/memory/graph/relationship -- create new relationship
  router.post('/graph/relationship', memoryRoute('add graph relationship', async (req, res) => {
    const { source_id, target_id, keywords, description, weight } = req.body || {};
    if (!source_id || !target_id) {
      return res.status(400).json({ error: 'source_id and target_id are required' });
    }
    const result = await getMemIdx().addRelationship(source_id, target_id, {
      keywords,
      description,
      weight: weight !== undefined ? Number(weight) : undefined,
    });
    if (!result.ok) return res.status(400).json(result);
    res.json(result);
  }));

  // PUT /api/memory/graph/relationship/:edgeKey -- update relationship
  router.put('/graph/relationship/:edgeKey', memoryRoute('update graph relationship', async (req, res) => {
    const edgeKey = decodeURIComponent(req.params.edgeKey);
    if (!edgeKey.includes('||')) {
      return res.status(400).json({ error: 'Invalid edge key format' });
    }
    const result = await getMemIdx().updateRelationship(edgeKey, req.body || {});
    if (!result.ok) return res.status(404).json(result);
    res.json(result);
  }));

  // POST /api/memory/graph/relationship/supersede -- close an edge's valid-time
  // window (supersession). Body: { source, target, byEdgeKey? }. Superseded
  // edges are hidden from default graph search but remain queryable via asOf
  // (time-travel) or includeSuperseded. Mirrors the entity supersede route.
  router.post('/graph/relationship/supersede', memoryRoute('supersede graph relationship', async (req, res) => {
    const { source, target, byEdgeKey } = req.body || {};
    if (!source || !target) {
      return res.status(400).json({ ok: false, error: 'source and target are required' });
    }
    try {
      const result = await getMemIdx().supersedeRelationship(source, target, { byEdgeKey: byEdgeKey || '' });
      res.json(result);
    } catch (e) {
      const msg = e && e.message ? e.message : 'Supersede failed';
      // Fail fast: unknown edge -> 404, other issues -> 400.
      if (/not found/i.test(msg)) return res.status(404).json({ ok: false, error: msg });
      return res.status(400).json({ ok: false, error: msg });
    }
  }));

  // DELETE /api/memory/graph/relationship/:edgeKey -- delete relationship
  router.delete('/graph/relationship/:edgeKey', memoryRoute('delete graph relationship', async (req, res) => {
    const edgeKey = decodeURIComponent(req.params.edgeKey);
    if (!edgeKey.includes('||')) {
      return res.status(400).json({ error: 'Invalid edge key format' });
    }
    const result = await getMemIdx().deleteRelationship(edgeKey);
    if (!result.ok) return res.status(404).json(result);
    res.json(result);
  }));

  // POST /api/memory/graph/path/explain -- AI narrative for a graph path
  router.post('/graph/path/explain', memoryRoute('explain graph path', async (req, res) => {
    const { path: pathData } = req.body;
    if (!pathData || !pathData.nodes || pathData.nodes.length < 2) {
      return res.status(400).json({ error: 'Invalid path data' });
    }

    const nodeNames = pathData.nodes.map(n => n.entity_name).join(' -> ');
    const edgeLabels = pathData.edges.map(e => e.keywords || e.description || '').filter(Boolean).join('; ');

    const prompt = `You are analyzing a knowledge graph path. Explain in 2-3 sentences how these concepts are connected and why this path is significant:

Path: ${nodeNames}
Relationships: ${edgeLabels || 'direct connections'}

Be concise and insightful. Focus on what this connection reveals about the knowledge structure.`;

    const explanation = await completeText(projectRoot, prompt);
    res.json({ explanation });
  }));

  // POST /api/memory/graph/insights -- AI summary of graph structure
  router.post('/graph/insights', memoryRoute('graph insights', async (req, res) => {
    const { nodeCount, edgeCount, communities, gaps, bridges } = req.body ?? {};

    const commSummary = (communities || []).slice(0, 5)
      .map(c => `"${c.topEntities?.[0]?.entity_name || 'unnamed'}" (${c.size} members)`)
      .join(', ');
    const gapSummary = (gaps || []).slice(0, 5)
      .map(g => g.suggestion || `communities ${g.communityA}-${g.communityB}`)
      .join('; ');
    const bridgeSummary = (bridges || []).slice(0, 3)
      .map(b => b.entity_name)
      .join(', ');

    const prompt = `You are analyzing a knowledge graph with ${nodeCount || 0} entities and ${edgeCount || 0} relationships.

Top communities: ${commSummary || 'none detected'}
Knowledge gaps: ${gapSummary || 'none'}
Bridge nodes: ${bridgeSummary || 'none'}

In 3-5 sentences, provide insights about this knowledge graph: what topics dominate, where connections are strong or weak, and what the user might want to explore or add next. Be specific and actionable.`;

    const insights = await completeText(projectRoot, prompt);
    res.json({ insights });
  }));

  // --- File access routes (wildcard /:file(*) MUST come last) ---

  // GET /api/memory/knowledge/:domain -- list ONE knowledge domain folder.
  // Metadata only, deliberately: `GET /` above returns the full CONTENT of
  // every file it lists, and the live knowledge tree is far too large for that
  // shape. Contents are fetched one at a time through the wildcard GET below.
  // MUST be declared before the /:file(*) wildcard to be reachable at all.
  router.get('/knowledge/:domain', withErrorHandler('list knowledge domain', (req, res, next) => {
    const domain = req.params.domain;
    if (!isPlainSegment(domain)) {
      return res.status(403).json({ error: 'Invalid knowledge domain name' });
    }
    const dir = path.join(knowledgeDir, domain);
    try { assertContained(dir); } catch { return res.status(403).json({ error: 'Invalid knowledge domain name' }); }

    const rel = `knowledge/${domain}`;
    // `knowledge/learnings.md` is an existing allowed FILE whose URL collides
    // with this route. A name that names a file is a file request: hand it to
    // the wildcard instead of reporting it as an empty domain.
    const exists = fs.existsSync(dir);
    if (getAllowedFiles().includes(rel) || (exists && !fs.statSync(dir).isDirectory())) return next();
    // A declared domain whose folder is missing is a state the Expert Page
    // exists to SHOW, so it is a normal answer, not a 404 the client renders
    // as a crash. Matches resolveExpertProfile's `domainExists: false`.
    if (!exists) return res.json({ domain, path: rel, exists: false, files: [] });

    const files = fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const st = fs.statSync(path.join(dir, e.name));
        return {
          name: e.name,
          path: `${rel}/${e.name}`,
          type: getFileType(e.name),
          size: st.size,
          mtime: st.mtime.toISOString(),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json({ domain, path: rel, exists: true, files });
  }));

  // GET /api/memory/:file (supports nested paths via wildcard)
  router.get('/:file(*)', withErrorHandler('get memory file', (req, res) => {
    const file = req.params.file;
    if (!isReadable(file)) return res.status(403).json({ error: 'File not allowed' });
    const filePath = path.join(memoryDir, file);
    try { assertContained(filePath); } catch { return res.status(403).json({ error: 'File not allowed' }); }
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File not found' });
    // A knowledge path may name a directory; reading one would throw EISDIR
    // and surface as a 500. It is simply not a readable file.
    if (!fs.statSync(filePath).isFile()) return res.status(404).json({ error: 'File not found' });
    const content = fs.readFileSync(filePath, 'utf8');
    res.json({ name: file, type: getFileType(file), content });
  }));

  // PUT /api/memory/:file (supports nested paths via wildcard)
  router.put('/:file(*)', withErrorHandler('update memory file', (req, res) => {
    const file = req.params.file;
    // The WRITE gate, and deliberately NOT `isReadable`: knowledge files are
    // readable but must not become web-writable. Do not "unify" these two.
    const allowed = getAllowedFiles();
    if (!allowed.includes(file)) return res.status(403).json({ error: 'File not allowed' });
    const { content } = req.body;
    if (content === undefined) return res.status(400).json({ error: 'content required' });

    // Validate JSON files before saving
    if (file.endsWith('.json')) {
      try {
        JSON.parse(content);
      } catch (e) {
        return res.status(400).json({ error: `Invalid JSON: ${e.message}` });
      }
    }

    const filePath = path.join(memoryDir, file);
    try { assertContained(filePath); } catch { return res.status(403).json({ error: 'File not allowed' }); }
    // Ensure parent directory exists for nested files
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    atomicWrite(filePath, content);
    // Signal the memory index that a file was updated
    try {
      getMemIdx().markDirty();
    } catch { /* index may not be initialized yet */ }
    res.json({ ok: true });
  }));

  return router;
}
