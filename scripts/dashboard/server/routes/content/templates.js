import express from 'express';
import path from 'path';
import { loadTaskTemplates } from '../../lib/templateLoader.js';

export default function createTemplatesRouter(projectRoot) {
  const router = express.Router();
  const templatesDir = path.join(projectRoot, 'TASKS-EXAMPLES');

  // GET /api/templates - Return all available templates
  router.get('/', (req, res) => {
    try {
      const templates = loadTaskTemplates(templatesDir);
      res.json({ templates });
    } catch (error) {
      console.error('Failed to load templates:', error);
      res.status(500).json({ error: 'Failed to load templates' });
    }
  });

  return router;
}
