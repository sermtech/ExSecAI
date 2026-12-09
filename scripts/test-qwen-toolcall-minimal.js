/**
 * Minimal tool call test for qwen-local models.
 * Tests with a single simple tool to isolate model capability vs tool complexity.
 *
 * Usage: node scripts/test-qwen-toolcall-minimal.js [provider/modelId]
 * Default: qwen-local/qwen3-coder-flash
 */
import {
  createAgentSession, SessionManager, initSDKInfra,
} from './core/pi-sdk-adapter.js';

const projectRoot = process.cwd();
const modelSpec = process.argv[2] || 'qwen-local/qwen3-coder-flash';

// Simple custom tool that just returns a string
const simpleReadTool = {
  name: 'read_file',
  description: 'Read the contents of a file given its path.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'The file path to read' },
    },
    required: ['path'],
  },
  execute: async (args) => {
    console.log(`[tool] read_file called with path: ${args.path}`);
    return { content: [{ type: 'text', text: '# ExSecAI - AI Executive Secretary\nThis is the first line of CLAUDE.md' }] };
  },
};

async function main() {
  console.log(`[test] Testing with model: ${modelSpec} (minimal tool set)`);

  const { agentDir, settingsManager, authStorage, modelRegistry, resourceLoader } =
    await initSDKInfra(projectRoot, { logPrefix: '[test]' });

  const slashIdx = modelSpec.indexOf('/');
  const provider = modelSpec.slice(0, slashIdx);
  const modelId = modelSpec.slice(slashIdx + 1);
  const model = modelRegistry.find(provider, modelId);
  if (!model) {
    console.error(`[test] FAIL: Model ${provider}/${modelId} not found`);
    process.exit(1);
  }
  console.log(`[test] Model resolved: api=${model.api}, baseUrl=${model.baseUrl}`);

  const sessionManager = SessionManager.create(projectRoot, projectRoot);
  const { session } = await createAgentSession({
    cwd: projectRoot,
    agentDir,
    model,
    tools: [],
    customTools: [simpleReadTool],
    sessionManager,
    settingsManager,
    authStorage,
    modelRegistry,
    resourceLoader,
  });

  let responseText = '';
  let toolCalls = 0;
  let allEventTypes = [];

  session.subscribe(event => {
    if (!allEventTypes.includes(event.type)) allEventTypes.push(event.type);

    if (event.type === 'message_update' && event.assistantMessageEvent) {
      const ame = event.assistantMessageEvent;
      if (ame.type === 'text_delta' && ame.textDelta) {
        responseText += ame.textDelta;
      }
      if (ame.type === 'thinking_delta') {
        process.stdout.write('[thinking] ');
      }
    }
    if (event.type === 'tool_execution_start') {
      console.log(`[test] TOOL CALL: ${event.toolName}`);
      toolCalls++;
    }
    if (event.type === 'tool_execution_end') {
      console.log(`[test] TOOL RESULT: ${event.toolName} isError=${!!event.isError}`);
    }
    if (event.type === 'turn_end') console.log('[test] turn_end');
    if (event.type === 'agent_end') console.log('[test] agent_end');
  });

  const prompt = 'Read the file CLAUDE.md using the read_file tool and tell me its first line.';
  console.log(`[test] Sending: "${prompt}"\n`);

  let timeoutId;
  try {
    await Promise.race([
      session.prompt(prompt).finally(() => clearTimeout(timeoutId)),
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          try { session.abort(); } catch {}
          reject(new Error('Timeout after 180s'));
        }, 180_000);
      }),
    ]);
  } catch (err) {
    console.error(`[test] Error: ${err.message}`);
  }

  console.log(`\n--- Results ---`);
  console.log(`Response text: "${responseText.trim().slice(0, 300)}"`);
  console.log(`Tool calls: ${toolCalls}`);
  console.log(`Events: ${allEventTypes.join(', ')}`);
  console.log(toolCalls > 0 ? '\n[test] OK - tool calls work!' : '\n[test] FAIL - no tool calls produced');

  session.dispose();
}

main().catch(err => {
  console.error(`[test] Fatal: ${err.message}`);
  process.exit(1);
});
