#!/usr/bin/env node
/**
 * Give every existing untitled chat (General and workspace) a 2-4 word title, once.
 *
 *   node --import tsx/esm scripts/backfill-chat-titles.js --data-root=<dir> --dry-run [--json]
 *   node --import tsx/esm scripts/backfill-chat-titles.js --data-root=<dir> --yes [--json]
 *
 * Plan docs/plans/2026-11-06-chat-nav-findability.md (AC16). New chats are titled by
 * the dashboard after their first reply (lib/chat-auto-title.js); this catches up the
 * chats made before that existed. A candidate is untitled AND has a reply; a chat the
 * owner named, and an empty "New chat", are left alone. Same rules as the live path:
 * one model turn each through the automation llm runner (cost banked into the data
 * root's MEMORY/), a rename always wins, `updatedAt` is kept.
 *
 * SAFETY: `--data-root=` is REQUIRED -- EXSECAI_DATA_DIR points at the live root on
 * this machine, so a run never picks it up by accident. `--dry-run` lists the
 * candidates and calls nothing; a real run also needs `--yes`.
 *
 * stdout: one line per chat, or with `--json` one JSON object as the LAST line:
 * `{dryRun, candidates, titled, failed}`. stderr: diagnostics.
 * Exit: 0 done (or listed), 1 some chats failed, 2 usage error or could not run.
 */
import fs from 'fs';
import path from 'path';

import { exitOnHelp } from './core/cli-help.js';
import { createWorkspaceContext } from './dashboard/server/lib/workspace-context.js';
import { WorkspaceManager } from './dashboard/server/lib/workspace-manager.js';
import { backfillChatTitles } from './dashboard/server/lib/chat-auto-title.js';
import { createLlmRunner } from './supervisor/automation-llm.js';

const USAGE = 'usage: node --import tsx/esm scripts/backfill-chat-titles.js --data-root=<dir> (--dry-run | --yes) [--json]';
exitOnHelp(USAGE);

const args = process.argv.slice(2);
const usageError = (message) => {
  console.error(`${message}\n${USAGE}`);
  process.exit(2);
};
const KNOWN = ['--dry-run', '--yes', '--json'];
for (const a of args) if (!KNOWN.includes(a) && !a.startsWith('--data-root=')) usageError(`unknown option ${a}`);
const dataRootArg = args.find((a) => a.startsWith('--data-root='))?.slice('--data-root='.length);
const dryRun = args.includes('--dry-run');
const yes = args.includes('--yes');
const asJson = args.includes('--json');

if (!dataRootArg) usageError('--data-root=<dir> is required (EXSECAI_DATA_DIR is never used: it names the live root here)');
if (!dryRun && !yes) usageError('this writes titles into the data root: pass --dry-run to list, or --yes to write');
const dataRoot = path.resolve(dataRootArg);
if (!fs.existsSync(dataRoot)) usageError(`data root does not exist: ${dataRoot}`);

try {
  const ctx = createWorkspaceContext(dataRoot);
  const wsManager = new WorkspaceManager(path.join(ctx.configDir, 'workspaces.json'));
  const runner = dryRun ? null : createLlmRunner({ dataRoot, memoryDir: ctx.memoryDir, log: (m) => console.error(m) });
  const result = await backfillChatTitles({
    dataRoot, wsManager, dryRun,
    ask: (prompt) => runner.ask(prompt, { timeoutMs: 120_000 }),
    log: (m) => console.error(m),
  });
  if (asJson) {
    process.stdout.write(`${JSON.stringify({ dryRun, ...result })}\n`);
  } else if (dryRun) {
    for (const c of result.candidates) process.stdout.write(`${c.workspaceId}/${c.chatId}\t${c.firstMessage}\n`);
    process.stdout.write(`${result.candidates.length} untitled chat(s) with a reply\n`);
  } else {
    for (const t of result.titled) process.stdout.write(`titled ${t.workspaceId}/${t.chatId}\t${t.title}\n`);
    for (const f of result.failed) process.stdout.write(`FAILED ${f.workspaceId}/${f.chatId}\n`);
    process.stdout.write(`${result.titled.length} titled, ${result.failed.length} failed, of ${result.candidates.length}\n`);
  }
  process.exit(result.failed.length > 0 ? 1 : 0);
} catch (err) {
  console.error(`backfill-chat-titles: ${err.message}`);
  process.exit(2);
}
