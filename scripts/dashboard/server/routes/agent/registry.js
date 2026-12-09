import { Router } from 'express';
import { ClawHubService, ClawHubError } from '../../lib/clawhub-service.js';
import { withErrorHandler } from '../../lib/route-helpers.js';

/**
 * REST API for ClawHub skill registry integration.
 * Supports searching, browsing, installing, and managing skills
 * from both ClawHub (clawhub.ai) and ClawHub-core registries.
 *
 * @param {string} projectRoot
 * @param {string} skillsDir - path to .pi/skills/
 * @param {string} configDir - path to CONFIG/
 * @returns {import('express').Router}
 */
export default function registryRouter(projectRoot, skillsDir, configDir) {
  const router = Router();
  const service = new ClawHubService(projectRoot, skillsDir, configDir);

  // A ClawHubError carries its real status (400 bad ref, 404 unknown, 409
  // ambiguous slug with `code` + `matches[].ref`, 429, 502 upstream) instead of a
  // generic 500; anything else still reaches withErrorHandler's 500.
  function clawhubRoute(action, fn) {
    return withErrorHandler(action, async (req, res, next) => {
      try {
        await fn(req, res, next);
      } catch (err) {
        if (!(err instanceof ClawHubError)) throw err;
        const body = { error: err.message };
        if (err.code) body.code = err.code;
        if (err.matches) body.matches = err.matches;
        res.status(err.status).json(body);
      }
    });
  }

  function safeParseInt(val, fallback) {
    const n = parseInt(val, 10);
    return Number.isNaN(n) ? fallback : Math.max(1, Math.min(n, 100));
  }

  // GET /api/registry/search?q=...&limit=20&registry=clawhub
  router.get('/search', clawhubRoute('search registry', async (req, res) => {
    const { q, limit = '20', registry = 'clawhub' } = req.query;
    if (!q || String(q).trim().length < 2) {
      return res.json({ skills: [], total: 0 });
    }
    const result = await service.search(String(q), safeParseInt(limit, 20), String(registry));
    res.json(result);
  }));

  // GET /api/registry/browse?limit=24&cursor=...&sort=updated&registry=clawhub
  router.get('/browse', clawhubRoute('browse registry', async (req, res) => {
    const { limit = '24', cursor, sort = 'updated', registry = 'clawhub' } = req.query;
    const result = await service.browse({
      limit: safeParseInt(limit, 24),
      cursor: cursor ? String(cursor) : null,
      sort: String(sort),
      registry: String(registry),
    });
    res.json(result);
  }));

  // GET /api/registry/skills/:ref?registry=clawhub -- :ref is a slug or an
  // encodeURIComponent'd "@owner/slug" (the `ref` every list item carries)
  router.get('/skills/:slug', clawhubRoute('get registry skill', async (req, res) => {
    const { slug } = req.params;
    const { registry = 'clawhub' } = req.query;
    const result = await service.getSkillDetails(slug, String(registry));
    res.json(result);
  }));

  // GET /api/registry/skills/:slug/versions
  router.get('/skills/:slug/versions', clawhubRoute('get skill versions', async (req, res) => {
    const { slug } = req.params;
    const versions = await service.getVersionHistory(slug);
    res.json({ versions });
  }));

  // GET /api/registry/skills/:slug/preview?registry=clawhub
  router.get('/skills/:slug/preview', clawhubRoute('preview skill', async (req, res) => {
    const { slug } = req.params;
    const { registry = 'clawhub' } = req.query;
    const result = await service.previewSkillContent(slug, String(registry));
    res.json(result);
  }));

  // POST /api/registry/install  { slug, version?, registry? } -- slug may be a "@owner/slug" ref
  router.post('/install', clawhubRoute('install skill', async (req, res) => {
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({ error: 'Invalid request body' });
    }
    const { slug, version, registry = 'clawhub' } = req.body;
    if (!slug || typeof slug !== 'string') {
      return res.status(400).json({ error: 'slug is required and must be a string' });
    }
    const result = await service.installSkill(slug, version, registry);
    res.json(result);
  }));

  // DELETE /api/registry/uninstall/:slug
  router.delete('/uninstall/:slug', clawhubRoute('uninstall skill', async (req, res) => {
    const { slug } = req.params;
    const result = await service.uninstallSkill(slug);
    res.json(result);
  }));

  // POST /api/registry/update/:slug  { version? }
  router.post('/update/:slug', clawhubRoute('update skill', async (req, res) => {
    const { slug } = req.params;
    const { version } = req.body || {};
    const result = await service.updateSkill(slug, version);
    res.json(result);
  }));

  // GET /api/registry/installed
  router.get('/installed', clawhubRoute('list installed skills', (req, res) => {
    const skills = service.getInstalledSkills();
    res.json({ skills });
  }));

  // GET /api/registry/updates
  router.get('/updates', clawhubRoute('check updates', async (req, res) => {
    const updates = await service.checkUpdates();
    res.json({ updates });
  }));

  return router;
}
