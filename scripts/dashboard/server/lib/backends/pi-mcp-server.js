/**
 * pi-mcp-server -- a standalone stdio MCP server that exposes the repo's Pi
 * custom agent tools (createSharedAgentTools) to a local Claude Code session.
 *
 * It is spawned BY `claude` (which is the MCP client) via the `--mcp-config`
 * that ClaudeBackend passes; the Claude agent then sees the tools as
 * `mcp__pi__<name>` (memory_write/search, memory_graph_query, create_task,
 * memory_enrich). spawn_subagent is intentionally NOT exposed
 * (it needs the dashboard's in-process runtime, unavailable to this child).
 *
 * Run: `node scripts/dashboard/server/lib/backends/pi-mcp-server.js <projectRoot>`
 *
 * CRITICAL: a stdio MCP server must emit ONLY MCP protocol JSON on stdout.
 * createSharedAgentTools' logFn is redirected to stderr so tool logs never
 * corrupt the protocol stream.
 */
import { fileURLToPath, pathToFileURL } from 'url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ListToolsRequestSchema, CallToolRequestSchema, ErrorCode, McpError,
} from '@modelcontextprotocol/sdk/types.js';

/**
 * Default tools factory: the real Pi shared tools, with the shared memory index
 * (LanceDB lazy-loads on first search) and logging routed to stderr. Leaving
 * spawnSubagentFn/env null excludes the gated tools (spawn_subagent,
 * insight_feedback).
 */
async function defaultToolsFactory(projectRoot, { capabilityTools = false, chatId = null, workspaceId = null, projectDir = null } = {}) {
  const { createSharedAgentTools } = await import('../../../../supervisor/shared-agent-tools.js');
  const { getSharedMemoryIndex } = await import('../memory-index-singleton.js');
  const memoryIndex = getSharedMemoryIndex(projectRoot);
  // memory_write scope 'self': a MAIN chat's agent, read from its chat record at each call (an agent
  // switched mid-chat is followed). A workspace chat has no agent; a chat-less bridge has no chat.
  const chatStore = chatId && !workspaceId ? await import('../chat-store.js') : null;
  return createSharedAgentTools(projectRoot, {
    sourceLabel: 'claude-pi-mcp',
    memoryIndex,
    // Only the CHAT variant of the config (--capability-tools) turns these on; a
    // council seat's bridge never does (pi-mcp-config.js).
    capabilityTools,
    // --chat-id (+ --workspace-id for a workspace agent chat): adds chat_control
    // bound to that chat.
    chatId,
    workspaceId,
    agentName: chatStore ? () => chatStore.loadChat(projectRoot, chatId)?.agent || null : null,
    projectDir,
    logFn: (...a) => console.error('[pi-mcp]', ...a),
  });
}

/**
 * Build (but do not connect) the MCP server. `toolsFactory(projectRoot)` is
 * injectable so tests supply fake tools and never load LanceDB.
 * @param {string} projectRoot
 * @param {{ toolsFactory?: (root:string, opts:object)=>(Array|Promise<Array>), capabilityTools?: boolean,
 *   chatId?: string|null, workspaceId?: string|null, projectDir?: string|null }} [opts]
 * @returns {Promise<import('@modelcontextprotocol/sdk/server/index.js').Server>}
 */
export async function buildPiMcpServer(projectRoot, { toolsFactory, capabilityTools = false, chatId = null, workspaceId = null, projectDir = null } = {}) {
  const tools = await (toolsFactory || defaultToolsFactory)(projectRoot, { capabilityTools, chatId, workspaceId, projectDir });

  const server = new Server(
    { name: 'pi', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.parameters,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const tool = tools.find((t) => t.name === req.params.name);
    if (!tool) {
      throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${req.params.name}`);
    }
    try {
      const result = await tool.execute(`mcp-${req.params.name}`, req.params.arguments || {});
      return { content: result.content || [{ type: 'text', text: '' }] };
    } catch (err) {
      return { content: [{ type: 'text', text: String((err && err.message) || err) }], isError: true };
    }
  });

  return server;
}

/**
 * Release what this process holds and exit. Idempotent.
 *
 * WHY IT EXISTS: this server holds a MemoryIndex -- which owns a chokidar watch
 * over MEMORY/ and a ref'd ONNX worker thread -- so its event loop never empties
 * on its own. Nothing here ever released either, and the MCP SDK's
 * StdioServerTransport registers only `data` and `error` on stdin, so a child
 * whose parent died without a tree-kill stayed alive indefinitely holding both.
 *
 * The MCP stdio spec (2026-07-28) is explicit: servers SHOULD exit promptly when
 * stdin closes or reads return EOF, and on Windows -- no POSIX process groups,
 * no signals worth the name -- that is the ONLY portable parent-death signal.
 *
 * Listening for 'end'/'close' does not steal bytes from the transport: only a
 * 'data' or 'readable' listener puts a stream into flowing mode.
 * @param {string} why
 */
let shuttingDown = false;
async function shutdownAndExit(why) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.error(`[pi-mcp] shutting down (${why})`);
  // A shutdown that can hang is not a shutdown -- it is the orphan this exists
  // to prevent, wearing a different name. Whatever happens, the process goes.
  const hardExit = setTimeout(() => process.exit(0), 3000);
  if (typeof hardExit.unref === 'function') hardExit.unref();
  try {
    const { shutdownSharedMemoryIndex } = await import('../memory-index-singleton.js');
    await shutdownSharedMemoryIndex();
  } catch (err) {
    console.error('[pi-mcp] shutdown note:', (err && err.message) || err);
  }
  process.exit(0);
}

/**
 * The CLI args pi-mcp-config.js writes:
 * `<server> <projectRoot> [--capability-tools] [--chat-id <id>] [--workspace-id <id>] [--project-dir <dir>]`.
 * @param {string[]} argv process.argv
 */
export function parsePiMcpServerArgs(argv) {
  const rest = argv.slice(2);
  /** @param {string} flag */
  const valueAt = (flag) => { const i = rest.indexOf(flag); return i >= 0 ? i + 1 : -1; };
  const chatIdAt = valueAt('--chat-id');
  const workspaceIdAt = valueAt('--workspace-id');
  const projectDirAt = valueAt('--project-dir');
  // A flag's value is not a positional argument.
  const positional = rest.filter((a, i) => !a.startsWith('--') && i !== chatIdAt && i !== workspaceIdAt && i !== projectDirAt);
  return {
    projectRoot: positional[0] || process.cwd(),
    capabilityTools: rest.includes('--capability-tools'),
    chatId: chatIdAt >= 0 ? (rest[chatIdAt] || null) : null,
    workspaceId: workspaceIdAt >= 0 ? (rest[workspaceIdAt] || null) : null,
    projectDir: projectDirAt >= 0 ? (rest[projectDirAt] || null) : null,
  };
}

// CLI entry: wire stdio transport when run directly by `claude`.
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const { projectRoot, capabilityTools, chatId, workspaceId, projectDir } = parsePiMcpServerArgs(process.argv);

  process.stdin.once('end', () => { shutdownAndExit('stdin EOF'); });
  process.stdin.once('close', () => { shutdownAndExit('stdin closed'); });
  process.on('SIGTERM', () => { shutdownAndExit('SIGTERM'); });
  process.on('SIGINT', () => { shutdownAndExit('SIGINT'); });

  buildPiMcpServer(projectRoot, { capabilityTools, chatId, workspaceId, projectDir })
    .then((server) => server.connect(new StdioServerTransport()))
    .catch((err) => { console.error('[pi-mcp] fatal:', err); process.exit(1); });
}

// Exported for pi-mcp-config.js to resolve this file's absolute path.
export const PI_MCP_SERVER_PATH = fileURLToPath(import.meta.url);
