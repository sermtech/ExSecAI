export interface Workspace {
  id: string;
  name: string;
  directory: string;
  createdAt: string;
  lastOpenedAt: string;
  model: string | null;
  agent: string | null;
  color: string;
  /** What the Changes panel tracks. Absent = resolved by the server (code only at a git repo top-level). */
  kind?: WorkspaceKind;
  /** Owner agent pack slug. Absent when unowned. */
  owner?: string;
  private?: boolean;
  visitors?: string[];
  /** Side panel flags, kept on the server record. Present (true) only when set; absent = false. */
  pinned?: boolean;
  hidden?: boolean;
  /** Set when the owner pack no longer exists. */
  ownerError?: string | null;
}

export type WorkspaceKind = 'code' | 'documents';

export interface CreateWorkspaceInput {
  name: string;
  directory: string;
  model?: string;
  agent?: string;
  color?: string;
}

export interface WorkspaceScheduleEntry {
  id: string;
  cron: string;
  title: string;
  prompt: string;
  mode?: 'local' | 'worktree';
  createdAt: string;
  nextRun?: string | null;
  lastFired?: string | null;
}
