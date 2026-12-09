/**
 * Standalone model health diagnostic.
 * Creates a session with the configured model, sends a trivial prompt,
 * and prints response content + usage stats.
 *
 * Usage: node scripts/test-model.js
 */
import {
  createAgentSession, createCodingTools, SessionManager, getApiProvider, initSDKInfra,
} from './core/pi-sdk-adapter.js';

const projectRoot = process.cwd();

async function main() {
  const { agentDir, settingsManager, authStorage, modelRegistry, resourceLoader } =
    await initSDKInfra(projectRoot, { logPrefix: '[test-model]' });

  const provider = settingsManager.getDefaultProvider();
  const modelId = settingsManager.getDefaultModel();
  console.log(`[test-model] Configured provider: ${provider}, model: ${modelId}`);

  let model = null;
  if (provider && modelId) {
    model = modelRegistry.find(provider, modelId);
  }
  if (!model) {
    console.error(`[test-model] FAIL: Model ${provider}/${modelId} not found in registry`);
    process.exit(1);
  }
  console.log(`[test-model] Resolved model: ${model.id} (api: ${model.api})`);

  // Verify provider in global API registry
  const providerOk = !!getApiProvider(model.api);
  console.log(`[test-model] Provider "${model.api}" in API registry: ${providerOk}`);
  if (!providerOk) {
    console.error(`[test-model] FAIL: Provider "${model.api}" not found in global API registry`);
    process.exit(1);
  }

  const sessionManager = SessionManager.create(projectRoot, projectRoot);
  const { session } = await createAgentSession({
    cwd: projectRoot,
    agentDir,
    model,
    tools: createCodingTools(projectRoot),
    sessionManager,
    settingsManager,
    authStorage,
    modelRegistry,
    resourceLoader,
  });

  let responseText = '';
  session.subscribe(event => {
    if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta' && event.assistantMessageEvent.textDelta) {
      responseText += event.assistantMessageEvent.textDelta;
    }
  });

  console.log('[test-model] Sending prompt: "Reply with the word HELLO"');
  let timeoutId;
  await Promise.race([
    session.prompt('Reply with the word HELLO. Do not use any tools.').finally(() => clearTimeout(timeoutId)),
    new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        try { session.abort(); } catch { /* ignore */ }
        reject(new Error('Test prompt timed out after 60 seconds'));
      }, 60_000);
    }),
  ]);

  let stats = null;
  try { stats = session.getSessionStats(); } catch { /* ignore */ }

  console.log('\n--- Results ---');
  console.log(`Response text: "${responseText.trim()}"`);
  console.log(`Usage: input=${stats?.tokens?.input ?? '?'}, output=${stats?.tokens?.output ?? '?'}, total=${stats?.tokens?.total ?? '?'}`);
  console.log(`Cost: $${(stats?.cost || 0).toFixed(6)}`);

  if (!responseText.trim()) {
    console.error('[test-model] FAIL: Model returned empty response');
    session.dispose();
    process.exit(1);
  }

  console.log('[test-model] OK: Model responded with non-empty content');
  session.dispose();
}

main().catch(err => {
  console.error(`[test-model] Fatal: ${err.message}`);
  process.exit(1);
});
