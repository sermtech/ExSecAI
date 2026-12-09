import { Router } from 'express';
import { AiExpandService } from '../../lib/ai-expand-service.js';
import { withErrorHandler } from '../../lib/route-helpers.js';

const VALID_TYPES = ['persona', 'task', 'prd', 'brief', 'recurring-task', 'agent-role', 'suggest-archetypes', 'council-design'];

/**
 * POST /api/ai/expand -- AI-powered content expansion
 * Body: { type: string, prompt: string, context?: object }
 * Returns: { result: object, model: string }
 */
export default function aiExpandRouter(projectRoot) {
  const router = Router();
  const service = new AiExpandService(projectRoot);

  router.post('/expand', withErrorHandler('expand with ai', async (req, res) => {
    const { type, prompt, context } = req.body || {};

    if (!type || !VALID_TYPES.includes(type)) {
      return res.status(400).json({ error: `Invalid type. Must be one of: ${VALID_TYPES.join(', ')}` });
    }
    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
      return res.status(400).json({ error: 'Prompt is required' });
    }

    try {
      const { result, model } = await service.expand(type, prompt, context || {});
      res.json({ result, model });
    } catch (err) {
      console.error('[AiWizard] Expand error:', err.message);
      res.status(500).json({ error: err.message });
    }
  }));

  return router;
}
