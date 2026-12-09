/**
 * Test qwen-local tool call handling through the Pi SDK.
 * Creates a session with qwen-local model, sends a prompt requiring tool use,
 * and logs all events to diagnose where tool calls break.
 *
 * Usage: node scripts/test-qwen-toolcall.js [provider/modelId]
 * Default: qwen-local/qwen3-coder-flash
 */
import {
  createAgentSession, createCodingTools, SessionManager, getApiProvider, initSDKInfra,
} from './core/pi-sdk-adapter.js';

const projectRoot = process.cwd();
const modelSpec = process.argv[2] || 'qwen-local/qwen3-coder-flash';

async function main() {
  console.log(`[test-toolcall] Testing tool calls with model: ${modelSpec}`);

  const { agentDir, settingsManager, authStorage, modelRegistry, resourceLoader } =
    await initSDKInfra(projectRoot, { logPrefix: '[test-toolcall]' });

  // Parse modelSpec
  const slashIdx = modelSpec.indexOf('/');
  if (slashIdx === -1) {
    console.error('[test-toolcall] FAIL: modelSpec must be "provider/modelId"');
    process.exit(1);
  }
  const provider = modelSpec.slice(0, slashIdx);
  const modelId = modelSpec.slice(slashIdx + 1);

  const model = modelRegistry.find(provider, modelId);
  if (!model) {
    console.error(`[test-toolcall] FAIL: Model ${provider}/${modelId} not found in registry`);
    process.exit(1);
  }
  console.log(`[test-toolcall] Resolved model: ${model.id} (api: ${model.api}, baseUrl: ${model.baseUrl})`);

  const providerOk = !!getApiProvider(model.api);
  console.log(`[test-toolcall] Provider "${model.api}" in API registry: ${providerOk}`);
  if (!providerOk) {
    console.error(`[test-toolcall] FAIL: Provider "${model.api}" not found`);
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
  let toolCallsSeen = [];
  let toolResultsSeen = [];
  let allEvents = [];

  session.subscribe(event => {
    allEvents.push(event.type);

    if (event.type === 'message_update' && event.assistantMessageEvent) {
      const ame = event.assistantMessageEvent;
      if (ame.type === 'text_delta' && ame.textDelta) {
        responseText += ame.textDelta;
      }
      if (ame.type === 'toolcall_start') {
        console.log(`[test-toolcall] EVENT: toolcall_start`);
      }
      if (ame.type === 'toolcall_delta') {
        // Don't log every delta, too noisy
      }
      if (ame.type === 'toolcall_end') {
        console.log(`[test-toolcall] EVENT: toolcall_end`);
      }
    }

    if (event.type === 'tool_execution_start') {
      console.log(`[test-toolcall] EVENT: tool_execution_start: ${event.toolName} id=${event.toolCallId}`);
      toolCallsSeen.push({ name: event.toolName, id: event.toolCallId, input: event.input });
    }
    if (event.type === 'tool_execution_end') {
      console.log(`[test-toolcall] EVENT: tool_execution_end: ${event.toolName} isError=${!!event.isError}`);
      toolResultsSeen.push({ name: event.toolName, isError: !!event.isError });
    }

    if (event.type === 'turn_end') {
      console.log('[test-toolcall] EVENT: turn_end');
    }
    if (event.type === 'agent_end') {
      console.log('[test-toolcall] EVENT: agent_end');
    }
  });

  const prompt = 'Read the file CLAUDE.md and tell me its first line. Use the read tool.';
  console.log(`\n[test-toolcall] Sending prompt: "${prompt}"`);

  let timeoutId;
  try {
    await Promise.race([
      session.prompt(prompt).finally(() => clearTimeout(timeoutId)),
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          try { session.abort(); } catch { /* ignore */ }
          reject(new Error('Test prompt timed out after 180 seconds'));
        }, 180_000);
      }),
    ]);
  } catch (err) {
    console.error(`[test-toolcall] Prompt error: ${err.message}`);
  }

  console.log('\n--- Results ---');
  console.log(`Response text: "${responseText.trim().slice(0, 500)}${responseText.length > 500 ? '...' : ''}"`);
  console.log(`Tool calls seen: ${toolCallsSeen.length}`);
  for (const tc of toolCallsSeen) {
    const inputStr = tc.input != null ? JSON.stringify(tc.input).slice(0, 200) : '(none)';
    console.log(`  - ${tc.name} (id: ${tc.id}) input: ${inputStr}`);
  }
  console.log(`Tool results seen: ${toolResultsSeen.length}`);
  console.log(`Event types: ${[...new Set(allEvents)].join(', ')}`);

  if (toolCallsSeen.length === 0) {
    console.log('\n[test-toolcall] FAIL: No tool calls were executed. The model did not trigger tool use.');
    console.log('[test-toolcall] This could mean:');
    console.log('  1. The streaming response did not contain tool_calls (check server)');
    console.log('  2. The openai-fixed extension did not correct stopReason to "toolUse"');
    console.log('  3. The model chose to answer with text instead of using tools');
  } else {
    console.log('\n[test-toolcall] OK: Tool calls were executed successfully!');
  }

  session.dispose();
}

main().catch(err => {
  console.error(`[test-toolcall] Fatal: ${err.message}`);
  console.error(err.stack);
  process.exit(1);
});
