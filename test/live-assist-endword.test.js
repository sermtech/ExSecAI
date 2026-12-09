/**
 * Live Assist finalizes its transcripts SERVER-side, through THE shared helper.
 *
 * History, because it is the reason this file exists: the endword strip lived
 * only in the client hook's `sttResult` effect, and `LiveAssistPage.tsx` passes
 * `sttResult: null` because Live Assist's transcripts are delivered server-side
 * (`onSttResult` -> chunkQueue -> the agent). So on the one hands-free surface
 * the mode exists for, the agent read "...run the tests over to you" verbatim.
 * Every client test passed, because they all drove the hook path Live Assist
 * does not use.
 *
 * The fix graduated (2026-08-25): both delivery sites now call
 * `finalizeRoutedTranscript` (scripts/core/voice-routing.js), which owns the
 * tail strip AND the head strip, so a future third site cannot forget either --
 * a site that does not perform a strip cannot ship without one. Live Assist
 * passes `routing: undefined` because it does NOT participate in agent routing
 * in v1 (design section 8): only the end-phrase strip runs there.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { writeVoiceConfig } from '../scripts/core/voice-config.js';
import { finalizeRoutedTranscript } from '../scripts/core/voice-routing.js';

function seed(endpointPatch) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-endword-'));
  const configDir = path.join(root, 'CONFIG');
  fs.mkdirSync(configDir, { recursive: true });
  if (endpointPatch) writeVoiceConfig(configDir, { endpoint: endpointPatch });
  return { root, configDir };
}

test('endword mode: the phrase is removed before the agent sees it', async () => {
  const { configDir } = seed({ mode: 'endword' });
  const { readVoiceConfig } = await import('../scripts/core/voice-config.js');
  const endpoint = readVoiceConfig(configDir).endpoint;
  assert.equal(endpoint.mode, 'endword');
  const out = finalizeRoutedTranscript('add a retry and run the tests over to you', {
    routing: undefined, endpointMode: endpoint.mode, endPhrases: endpoint.phrases,
  });
  assert.equal(out.text, 'add a retry and run the tests');
  // No routing means the helper can never cancel: Live Assist keeps every turn.
  assert.equal(out.cancelled, null);
  assert.equal(out.target, null);
});

test('a transcript that is ONLY the phrase becomes empty, and must not be sent', async () => {
  const { configDir } = seed({ mode: 'endword' });
  const { readVoiceConfig } = await import('../scripts/core/voice-config.js');
  const endpoint = readVoiceConfig(configDir).endpoint;
  const out = finalizeRoutedTranscript('over to you', {
    routing: undefined, endpointMode: endpoint.mode, endPhrases: endpoint.phrases,
  });
  assert.equal(out.text, '');
});

test('vad mode leaves the words alone -- "send it" is content there', async () => {
  const { configDir } = seed({ mode: 'vad' });
  const { readVoiceConfig } = await import('../scripts/core/voice-config.js');
  const endpoint = readVoiceConfig(configDir).endpoint;
  assert.equal(endpoint.mode, 'vad');
  const out = finalizeRoutedTranscript('tell him to send it', {
    routing: undefined, endpointMode: endpoint.mode, endPhrases: endpoint.phrases,
  });
  assert.equal(out.text, 'tell him to send it');
  assert.equal(out.cancelled, null);
});

test('the handler actually WIRES the shared helper -- not just the helper existing', async () => {
  // The 2026-08-19 defect was a missing call site, not a missing function, so
  // assert on the source: the transcript pushed to the agent queue must come
  // out of finalizeRoutedTranscript, with routing explicitly off.
  const src = fs.readFileSync(
    path.join(process.cwd(), 'scripts/dashboard/server/ws/live-assist-handler.js'), 'utf8'
  );
  assert.match(src, /import \{ finalizeRoutedTranscript \} from '\.\.\/\.\.\/\.\.\/core\/voice-routing\.js'/,
    'handler must use the ONE shared finalize helper, never a strip of its own');
  assert.match(src, /finalizeRoutedTranscript\(text, \{[\s\S]{0,200}?routing: undefined/,
    'Live Assist is out of routing in v1: routing must be explicitly undefined');
  assert.match(src, /const text = finalizeTranscript\(projectRoot, result\.text\)/,
    'the final transcript must be finalized before it is queued');
  assert.match(src, /chunkQueue\.push\(\{[\s\S]{0,120}?text,/,
    'the QUEUED text must be the finalized one, not result.text');
  assert.doesNotMatch(src, /text: result\.text/,
    'result.text must no longer reach the agent queue unfinalized');
  assert.doesNotMatch(src, /stripEndPhrase/,
    'the handler must not carry its own copy of the strip; the helper owns both strips');
});
