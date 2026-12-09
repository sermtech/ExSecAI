/**
 * Fixture builder for the `live_assist` capability's tests.
 *
 * There is no REST route that creates a live-assist session (see the header of
 * capabilities/live-assist.js): a session exists only inside a browser tab's
 * WebSocket connection until that tab stops it, at which point
 * `LiveAssistSession#_save` (live-assist-session.js) writes it to
 * `LIVE-ASSIST-SESSIONS/<file>.json`. So a fixture has to write that file
 * directly, in the exact shape `_save`/`getSessionData` produce.
 */
import fs from 'fs';
import path from 'path';

export function seedLiveAssistSession(sessionsDir, {
  id = `session-${Date.now()}`,
  status = 'active',
  agentName = 'researcher',
  now = Date.now(),
} = {}) {
  fs.mkdirSync(sessionsDir, { recursive: true });
  const runId = `run-${now}`;
  const ended = status === 'stopped';

  const data = {
    id,
    label: `Fixture ${agentName} session`,
    createdAt: new Date(now).toISOString(),
    endedAt: ended ? new Date(now + 60_000).toISOString() : null,
    status,
    config: { agentName, agentDescription: 'A fixture agent.', sessionMode: 'sliding' },
    runs: [{
      runId,
      startedAt: new Date(now).toISOString(),
      endedAt: ended ? new Date(now + 60_000).toISOString() : null,
      status: ended ? 'completed' : 'active',
      transcript: [
        {
          chunkId: 'c1', text: 'What is the capital of France?',
          timestamp: new Date(now).toISOString(), linkedCards: ['card-1'],
        },
      ],
      cards: [
        {
          cardId: 'card-1', chunkId: 'c1', title: 'Capital of France',
          summary: 'Paris is the capital of France.',
          fullContent: 'Paris is the capital and largest city of France.',
          skillsUsed: [],
          timestamp: new Date(now + 2000).toISOString(),
        },
      ],
      stats: { duration: 60, totalChunks: 1, totalCards: 1, tokensUsed: 0 },
    }],
    currentRunId: runId,
  };

  const fileName = `${new Date(now).toISOString().slice(0, 10)}_fixture-${id}.json`;
  fs.writeFileSync(path.join(sessionsDir, fileName), JSON.stringify(data, null, 2));
  return id;
}
