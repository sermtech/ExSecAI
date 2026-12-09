import { Router } from 'express';
import fsp from 'fs/promises';
import path from 'path';
import { atomicWrite } from '../../../../core/file-ops.js';
import { notFound, withErrorHandler } from '../../lib/route-helpers.js';
import {
  resolveSkillRoots,
  listSkillsFromRootsAsync,
  createCatalogCache,
  createFolderZip,
  streamZip,
} from '../../../../core/skill-agent-catalog.js';
import { quarantineSkill, restoreSkill, listTrash } from '../../../../core/skill-agent-trash.js';

/**
 * REST API for managing skills.
 * Skills are folders containing a SKILL.md, spanning app-local roots (.pi/skills,
 * .claude/skills) and global roots (Global Pi, Global Claude). App-local skills
 * are editable; global-only skills are download-only.
 */
export default function skillsRouter(skillDirs, { homedir, configDir } = {}) {
  const router = Router();
  const roots = () => resolveSkillRoots({ appSkillDirs: skillDirs, homedir });
  const trashLog = () => path.join(configDir || '.', 'skill-trash.jsonl');
  // One listing per router, read off the request path. Every route that changes
  // the set of skills or a description calls cache.invalidate() after its write.
  const cache = createCatalogCache({ load: () => listSkillsFromRootsAsync(roots()) });
  const findSkill = async (name) => {
    if (!name || typeof name !== 'string') return null;
    return (await cache.get()).find(s => s.name === name) || null;
  };

  function parseSkill(dirName, content) {
    const name = dirName;
    const instructionsMatch = content.match(/## Instructions\n([\s\S]*?)(?=## |\Z)/);
    const usageMatch = content.match(/## Usage Pattern\n([\s\S]*?)(?=## |\Z)/);
    const examplesMatch = content.match(/## Available Tools and Examples\n([\s\S]*?)(?=## |\Z)/);

    return {
      name,
      dirName,
      instructions: instructionsMatch ? instructionsMatch[1].trim() : '',
      usagePattern: usageMatch ? usageMatch[1].trim() : '',
      examples: examplesMatch ? examplesMatch[1].trim() : '',
      content,
    };
  }

  // Category detection patterns
  const CATEGORY_PATTERNS = [
    { keywords: ['-ui-'], category: 'UI Automation' },
    { keywords: ['scraper', 'crawler'], category: 'Research' },
    { keywords: ['workspace', 'browser'], category: 'Integration' },
    { keywords: ['writer', 'content'], category: 'Content' },
  ];

  function detectCategory(skillName) {
    for (const pattern of CATEGORY_PATTERNS) {
      if (pattern.keywords.some(keyword => skillName.includes(keyword))) {
        return pattern.category;
      }
    }
    return 'Other';
  }

  router.get('/', withErrorHandler('list skills', async (req, res) => {
    const skills = (await cache.get()).map(s => ({
      name: s.name,
      instructions: (s.oneLiner || '').split('\n')[0],
      category: detectCategory(s.name),
      source: s.source,
      editable: s.editable,
    }));
    res.json({ skills });
  }));

  // List quarantined (soft-deleted) skills. Declared before '/:name'.
  router.get('/trash', withErrorHandler('list skill trash', (req, res) => {
    res.json({ items: listTrash(trashLog()).filter(r => r.kind === 'skill') });
  }));

  // Download every skill as one zip. Declared before '/:name' so the literal
  // path is not captured as a skill name.
  router.get('/download-all', withErrorHandler('download all skills', async (req, res) => {
    const items = (await cache.get()).map(s => ({ absDir: s.absDir, name: s.name }));
    streamZip(res, createFolderZip(items), 'skills.zip');
  }));

  router.get('/:name/download', withErrorHandler('download skill', async (req, res) => {
    const skill = await findSkill(req.params.name);
    if (!skill) return notFound(res, 'Skill');
    streamZip(res, createFolderZip([{ absDir: skill.absDir, name: skill.name }]), `${skill.name}.zip`);
  }));

  router.get('/:name', withErrorHandler('read skill', async (req, res) => {
    const skill = await findSkill(req.params.name);
    if (!skill) return notFound(res, 'Skill');
    const skillPath = path.join(skill.absDir, 'SKILL.md');
    const content = await fsp.readFile(skillPath, 'utf8');
    res.json({ ...parseSkill(skill.name, content), source: skill.source, editable: skill.editable });
  }));

  router.put('/:name', withErrorHandler('update skill', async (req, res) => {
    const { content } = req.body;
    if (!content) return res.status(400).json({ error: 'content required' });
    const skill = await findSkill(req.params.name);
    if (!skill) return notFound(res, 'Skill');
    if (!skill.editable) return res.status(403).json({ error: 'Global skills are read-only' });
    atomicWrite(path.join(skill.absDir, 'SKILL.md'), content);
    cache.invalidate();
    res.json(parseSkill(skill.name, content));
  }));

  // Soft-delete: quarantine the skill across ALL roots (move real copies to a
  // sibling skills_DELETED/, remove junctions) so it stops loading on Claude and
  // Pi everywhere. Reversible via /restore. Replaces the old hard unlink.
  router.delete('/:name', withErrorHandler('delete skill', async (req, res) => {
    const skill = await findSkill(req.params.name);
    if (!skill) return notFound(res, 'Skill');
    if (!skill.editable) return res.status(403).json({ error: 'Global skills are read-only' });
    const rec = quarantineSkill({ roots: roots(), name: skill.name, trashLog: trashLog() });
    cache.invalidate();
    res.json({
      ok: true,
      trashed: rec.name,
      moved: rec.actions.filter(a => a.type === 'moved').length,
      linksRemoved: rec.actions.filter(a => a.type === 'link').length,
    });
  }));

  router.post('/:name/restore', withErrorHandler('restore skill', (req, res) => {
    const result = restoreSkill({ roots: roots(), name: req.params.name, trashLog: trashLog() });
    cache.invalidate();
    res.json({ ok: true, ...result });
  }));

  return router;
}
