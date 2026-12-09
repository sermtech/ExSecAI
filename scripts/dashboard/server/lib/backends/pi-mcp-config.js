/**
 * pi-mcp-config -- writes the `--mcp-config` JSON that tells `claude` to spawn
 * our pi-mcp-server (exposing Pi's custom tools as mcp__pi__*). Returns the
 * absolute path to the written config file.
 */
import fs from 'fs';
import { rm } from 'fs/promises';
import path from 'path';
import { ensureDir } from '../../../../core/file-ops.js';
import { PI_MCP_SERVER_PATH } from './pi-mcp-server.js';

/**
 * A chat's own config file; the ids become a filename, so they must look like ids.
 * @param {string} dir @param {any} chatId @param {any} [workspaceId]
 */
function chatConfigPath(dir, chatId, workspaceId = null) {
  if (workspaceId !== null) {
    if (!(typeof workspaceId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(workspaceId))) {
      throw new Error(`writePiMcpConfig: invalid workspaceId ${JSON.stringify(workspaceId)}`);
    }
    // agent-store's CHAT_ID_RE.
    if (!(typeof chatId === 'string' && /^ac-[a-z0-9-]{4,64}$/.test(chatId))) {
      throw new Error(`writePiMcpConfig: invalid chatId ${JSON.stringify(chatId)}`);
    }
    return path.join(dir, `pi-mcp-config-ws-${workspaceId}-${chatId}.json`);
  }
  if (!(typeof chatId === 'string' && /^chat-\d+-[a-z0-9]+$/.test(chatId))) {
    throw new Error(`writePiMcpConfig: invalid chatId ${JSON.stringify(chatId)}`);
  }
  return path.join(dir, `pi-mcp-config-chat-${chatId}.json`);
}

/**
 * Remove a deleted chat's own config file (MainChatPool#deleteChats,
 * WorkspaceAgentManager#deleteChat); absent is fine.
 * @param {{ projectRoot: string, destDir?: string, chatId: string, workspaceId?: string|null }} opts
 */
export async function removePiMcpConfig({ projectRoot, destDir, chatId, workspaceId = null }) {
  await rm(chatConfigPath(destDir || path.join(projectRoot, '.exsecai'), chatId, workspaceId), { force: true });
}

/**
 * @param {{ projectRoot?: string, destDir?: string, capabilityTools?: boolean, chatId?: string|null, workspaceId?: string|null, projectDir?: string|null }} [opts]
 *   capabilityTools: the CHAT variant (main chat and workspace chats) -- the server also
 *   exposes the app-capability tools. It is a SEPARATE file: a council seat and a chat
 *   writing one path would overwrite each other's variant mid-run.
 *   chatId: a MAIN chat's id -- its own file (`pi-mcp-config-chat-<id>.json`) and `--chat-id <id>`, which
 *   adds the `chat_control` tool bound to that chat. Must look like `chat-<digits>-<alnum>` (it is a filename).
 *   workspaceId: with chatId, a WORKSPACE agent chat (`ac-...`): its own file
 *   (`pi-mcp-config-ws-<workspaceId>-<chatId>.json`) and `--workspace-id <id>` as well.
 *   projectDir: with chatId, the project folder the chat works in (`--project-dir <dir>`): memory_write
 *   scope 'project' edits its MEMORY.md. A main chat's agent is NOT here: the bridge reads it from the
 *   chat record at each call (pi-mcp-server.js).
 * @returns {string} absolute path to the written mcp-config JSON
 */
export function writePiMcpConfig({ projectRoot, destDir, capabilityTools = false, chatId = null, workspaceId = null, projectDir = null } = {}) {
  if (!projectRoot) throw new Error('writePiMcpConfig requires { projectRoot }');
  // A shared (chat-less) config file would hand one chat's project to every other chat.
  if (projectDir && !chatId) throw new Error('writePiMcpConfig: projectDir needs a chatId (its own config file)');
  const dir = destDir || path.join(projectRoot, '.exsecai');
  ensureDir(dir);
  const cfgPath = (chatId !== null || workspaceId !== null) ? chatConfigPath(dir, chatId, workspaceId)
    : path.join(dir, capabilityTools ? 'pi-mcp-config-chat.json' : 'pi-mcp-config.json');
  // The pi-mcp-server's repo modules load under plain `node` (the project is
  // "type":"module"), so no tsx loader is needed in the command.
  const cfg = {
    mcpServers: {
      pi: { command: 'node', args: [PI_MCP_SERVER_PATH, projectRoot, ...(capabilityTools ? ['--capability-tools'] : []), ...(chatId ? ['--chat-id', chatId] : []), ...(workspaceId ? ['--workspace-id', workspaceId] : []), ...(projectDir ? ['--project-dir', projectDir] : [])] },
    },
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
  return cfgPath;
}
