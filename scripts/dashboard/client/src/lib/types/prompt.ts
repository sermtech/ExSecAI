export interface Prompt {
  id: string;
  title: string;
  text: string;
  folder: string;
  tags: string[];
  variables: string[];
  schedule?: string;
  /** Registered workspace id the prompt runs inside; absent = the data root. */
  workspace?: string;
  /** Required with `workspace`. */
  access?: 'read-only' | 'full';
  status?: string;
  lastRun?: string;
  nextRun?: string;
  lastUsedAt?: string;
  createdAt: string;
  updatedAt: string;
  fileName?: string;
}

export interface PromptRunFile {
  name: string;
  size: number;
  mtime: string;
}

export interface PromptRun {
  date: string;
  files: PromptRunFile[];
}
