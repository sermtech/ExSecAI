import { Router } from 'express';
import { listChains, loadChainState, updateChainStatus } from '../../../../supervisor/task-chain.js';

/**
 * Chain API endpoints for viewing and managing task chains.
 */
export default function chainsRouter(configDir, tasksDir) {
  const router = Router();

  // GET /api/chains - list all chains
  router.get('/', (req, res) => {
    const chains = listChains(configDir);
    // Update status of each chain from actual task files
    const updated = chains.map(chain => {
      try {
        return updateChainStatus(chain.id, configDir, tasksDir) || chain;
      } catch {
        return chain;
      }
    });
    res.json(updated);
  });

  // GET /api/chains/:id - get a specific chain
  router.get('/:id', (req, res) => {
    const chain = updateChainStatus(req.params.id, configDir, tasksDir);
    if (!chain) return res.status(404).json({ error: 'Chain not found' });
    res.json(chain);
  });

  return router;
}
