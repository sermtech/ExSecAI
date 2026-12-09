import { WebSocketServer } from 'ws';
import { broadcast, safeSend } from '../../lib/ws-helpers.js';

/** Pure, testable subscription registry. */
export function createThreadEventRouter() {
  const clientsByWorkspace = new Map();
  return {
    subscribe(workspaceId, ws) {
      if (!clientsByWorkspace.has(workspaceId)) clientsByWorkspace.set(workspaceId, new Set());
      clientsByWorkspace.get(workspaceId).add(ws);
    },
    unsubscribe(workspaceId, ws) {
      const set = clientsByWorkspace.get(workspaceId);
      if (set) { set.delete(ws); if (set.size === 0) clientsByWorkspace.delete(workspaceId); }
    },
    dispatch(workspaceId, threadId, event) {
      const set = clientsByWorkspace.get(workspaceId);
      if (set) broadcast(set, { type: 'thread_event', workspaceId, threadId, event });
    },
  };
}

export function setupWorkspaceThreadsWebSocket(threadManager) {
  const wss = new WebSocketServer({ noServer: true });
  const router = createThreadEventRouter();
  threadManager.onEvent = (workspaceId, threadId, event) => router.dispatch(workspaceId, threadId, event);

  wss.on('connection', (ws) => {
    let subscribed = null;
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return safeSend(ws, { type: 'error', error: 'Invalid JSON' }); }
      if (msg.type === 'subscribe' && msg.workspaceId) {
        if (subscribed) router.unsubscribe(subscribed, ws);
        subscribed = msg.workspaceId;
        router.subscribe(subscribed, ws);
        safeSend(ws, { type: 'subscribed', workspaceId: subscribed });
      }
    });
    ws.on('close', () => { if (subscribed) router.unsubscribe(subscribed, ws); });
    ws.on('error', () => { if (subscribed) router.unsubscribe(subscribed, ws); });
  });
  return { wss };
}
