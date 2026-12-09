/**
 * T2: Server integration tests.
 * Verifies that browser cleanup functions are correctly wired into
 * server lifecycle points by reading source code and checking call sites.
 *
 * These are static analysis integration tests -- they verify the wiring
 * exists in source code without starting the full server.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');

function readSource(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf-8');
}

describe('T2: Server integration -- cleanup wiring', () => {
  const serverIndex = readSource('scripts/dashboard/server/index.js');
  const browserCleanup = readSource('scripts/core/browser-cleanup.js');
  const agentChat = readSource('scripts/dashboard/server/lib/agent-chat.js');
  const channelRouter = readSource('scripts/dashboard/server/lib/channel-router.js');
  const liveAssistHandler = readSource('scripts/dashboard/server/ws/live-assist-handler.js');

  // T2.1: Startup cleanup
  it('T2.1 server index.js imports only cleanupAllBrowserSessions', () => {
    assert.ok(
      serverIndex.includes("import { cleanupAllBrowserSessions } from '../../core/browser-cleanup.js'"),
      'should import only cleanupAllBrowserSessions from core/browser-cleanup.js'
    );
    assert.ok(
      !serverIndex.includes('cleanupOrphanedChromium'),
      'index.js must not reference cleanupOrphanedChromium (the taskkill /IM sweep was removed)'
    );
    assert.ok(
      !/export[^\n]*cleanupOrphanedChromium/.test(browserCleanup),
      'browser-cleanup.js must not export cleanupOrphanedChromium'
    );
  });

  it('T2.1 server calls cleanupAllBrowserSessions on startup (outside setInterval)', () => {
    assert.ok(
      /cleanupAllBrowserSessions\(console\.log\)\.catch\(\(\) => \{\}\);/.test(serverIndex),
      'should call cleanupAllBrowserSessions(console.log) fire-and-forget on startup'
    );
  });

  // T2.2: Periodic cleanup
  it('T2.2 server sets up periodic cleanup every 30 minutes', () => {
    assert.ok(
      serverIndex.includes('setInterval('),
      'should use setInterval for periodic cleanup'
    );
    assert.ok(
      serverIndex.includes('30 * 60 * 1000'),
      'should use 30-minute interval (30 * 60 * 1000)'
    );
    const intervalPattern = /setInterval\(\(\) => \{[\s\S]*?cleanupAllBrowserSessions[\s\S]*?\}, 30 \* 60 \* 1000\)/;
    assert.ok(
      intervalPattern.test(serverIndex),
      'setInterval should call cleanupAllBrowserSessions'
    );
  });

  // T2.3: Graceful shutdown
  it('T2.3 shutdown function calls cleanupAllBrowserSessions', () => {
    // The shutdown function should exist and call cleanup before server.close()
    const shutdownPattern = /function shutdown\(\)[\s\S]*?cleanupAllBrowserSessions[\s\S]*?server\.close/;
    assert.ok(
      shutdownPattern.test(serverIndex),
      'shutdown() should call cleanupAllBrowserSessions before server.close()'
    );
  });

  it('T2.3 SIGINT and SIGTERM trigger shutdown', () => {
    assert.ok(
      serverIndex.includes("process.on('SIGINT', shutdown)"),
      'SIGINT should trigger shutdown'
    );
    assert.ok(
      serverIndex.includes("process.on('SIGTERM', shutdown)"),
      'SIGTERM should trigger shutdown'
    );
  });

  // T2.4: Chat reset
  it('T2.4 agent-chat.js imports cleanupAllBrowserSessions', () => {
    assert.ok(
      agentChat.includes('cleanupAllBrowserSessions'),
      'agent-chat.js should import cleanupAllBrowserSessions'
    );
  });

  it('T2.4 resetSession reaches cleanupAllBrowserSessions through the lane teardown', () => {
    // Since the two-lane refactor (406e530b) resetSession no longer calls the
    // cleanup inline: resetSession -> _teardownActiveLane -> _teardownLane ->
    // _teardownPiSession, which owns the cleanup call. Pin each hop.
    const body = (name) => {
      const m = new RegExp(String.raw`\n  (?:async )?${name}\([^)]*\) \{([\s\S]*?)\n  \}`).exec(agentChat);
      assert.ok(m, `${name}() not found in agent-chat.js`);
      return m[1];
    };
    assert.match(body('resetSession'), /_teardownActiveLane\(\)/);
    assert.match(body('_teardownActiveLane'), /_teardownLane\(/);
    assert.match(body('_teardownLane'), /_teardownPiSession\(\)/);
    assert.match(body('_teardownPiSession'), /cleanupAllBrowserSessions\(/);
  });

  // T2.5: Channel router reset
  it('T2.5 channel-router.js imports cleanupAllBrowserSessions', () => {
    assert.ok(
      channelRouter.includes('cleanupAllBrowserSessions'),
      'channel-router.js should import cleanupAllBrowserSessions'
    );
  });

  it('T2.5 close() calls cleanupAllBrowserSessions', () => {
    const closePattern = /\n  close\(\) \{[\s\S]*?cleanupAllBrowserSessions[\s\S]*?\n  \}/;
    assert.ok(
      closePattern.test(channelRouter),
      'close() should call cleanupAllBrowserSessions'
    );
  });

  // T2.6: Live-assist timeout
  it('T2.6 live-assist-handler has withTimeout wrapper', () => {
    assert.ok(
      liveAssistHandler.includes('withTimeout'),
      'should define withTimeout helper'
    );
  });

  it('T2.6 processChunk is wrapped in withTimeout with a settings-driven ceiling', () => {
    // The hardcoded 90s became chunkTimeoutMs() in f9b0a421 (local models need
    // minutes); the ceiling is now live_assist_chunk_timeout_ms.
    assert.match(
      liveAssistHandler,
      /withTimeout\(\s*session\.processChunk[\s\S]*?chunkTimeoutMs\(\)\s*,\s*'processChunk'/,
      'processChunk should be wrapped in withTimeout(..., chunkTimeoutMs(), ...)'
    );
    assert.ok(
      liveAssistHandler.includes('live_assist_chunk_timeout_ms'),
      'chunkTimeoutMs should read live_assist_chunk_timeout_ms'
    );
  });

  it('T2.6 timeout triggers session abort', () => {
    // When timeout fires, session.agentSession.abort() should be called
    const abortPattern = /timed out[\s\S]*?session\.agentSession\?\.abort\(\)|session\.agentSession\?\.abort\(\)[\s\S]*?timed out/;
    assert.ok(
      liveAssistHandler.includes('.abort()') &&
      liveAssistHandler.includes('timed out'),
      'should call abort() when timeout fires'
    );
  });
});
