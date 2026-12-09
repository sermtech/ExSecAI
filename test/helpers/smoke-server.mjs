// Minimal isolated harness for browser smoke of the thread UI.
// Mounts ONLY thread-related routes + workspaces + static client.
// No telegram, no scheduler, no trigger daemon - safe next to production.
import express from 'express';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';
import { WorkspaceManager } from '../../scripts/dashboard/server/lib/workspace-manager.js';
import { ThreadManager } from '../../scripts/dashboard/server/lib/thread-manager.js';
import workspaceThreadsRouter from '../../scripts/dashboard/server/routes/workspace/threads.js';
import workspacesRouter from '../../scripts/dashboard/server/routes/system/workspaces.js';
import { setupWorkspaceThreadsWebSocket } from '../../scripts/dashboard/server/routes/realtime/workspace-threads.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const CLIENT_DIST = path.join(PROJECT_ROOT, 'scripts', 'dashboard', 'client', 'dist');
const PORT = Number(process.env.SMOKE_PORT || 3210);

const tmpConfig = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-ws-')), 'workspaces.json');
const wsManager = new WorkspaceManager(tmpConfig);
const threadManager = new ThreadManager({ wsManager, projectRoot: PROJECT_ROOT });

const app = express();
app.use(express.json({ limit: '5mb' }));
// Threads router mounted before the generic workspaces router so the
// /:id/threads sub-path is matched first (express matches in mount order).
app.use('/api/workspaces/:id/threads', workspaceThreadsRouter(wsManager, threadManager));
app.use('/api/workspaces', workspacesRouter(wsManager, PROJECT_ROOT));
app.get('/api/models', (req, res) => res.json([]));      // ModelPicker tolerates empty
app.use(express.static(CLIENT_DIST));
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/') || req.path.startsWith('/ws/')) return res.status(404).json({ error: 'Not found' });
  res.sendFile(path.join(CLIENT_DIST, 'index.html'));
});

const server = app.listen(PORT, '127.0.0.1', () => console.log(`[smoke] up on ${PORT}, config ${tmpConfig}`));
const wsThreads = setupWorkspaceThreadsWebSocket(threadManager);
server.on('upgrade', (req, socket, head) => {
  if (req.url === '/ws/workspace-threads') {
    wsThreads.wss.handleUpgrade(req, socket, head, (ws) => wsThreads.wss.emit('connection', ws, req));
  } else { socket.destroy(); }
});
