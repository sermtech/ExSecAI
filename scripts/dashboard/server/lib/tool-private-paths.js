/**
 * Tool-private paths: real on disk in a workspace or thread worktree, but
 * artefacts of the tools rather than part of the user's change. ONE definition,
 * used by both halves of a thread review:
 *   - thread-diff-service.js hides them from every diff and refuses to revert them;
 *   - worktree-manager.js#mergeWorktree never stages or commits them,
 * so Approve-and-merge commits exactly the files the review showed (CODE-01,
 * 2026-10-27: a merge commit carried CHAT-SESSIONS/chat-*.json the review hid).
 *
 * Prefixes are relative to the repository / worktree root.
 *   .exsecai/      thread + agent records
 *   .worktrees/    thread worktrees
 *   CHAT-SESSIONS/ chat transcripts and subagent output (no longer written by
 *                  threads, kept for existing worktrees and older sessions)
 *   .ckb/ .serena/ code-intel MCP servers a Claude Code session inherits from
 *                  ~/.claude write logs and config into the cwd
 */
export const TOOL_PRIVATE_PREFIXES = Object.freeze(['.exsecai/', '.worktrees/', 'CHAT-SESSIONS/', '.ckb/', '.serena/']);

/** True when a root-relative, forward-slash path is tool-private. */
export const isToolPrivate = (p) => TOOL_PRIVATE_PREFIXES.some(prefix => p.startsWith(prefix));
