import type { ChildProcess, SpawnOptions } from 'child_process';

export interface ResolvedCliCommand {
  exec: string;
  prefixArgs: string[];
}

export function resolveCliCommand(cmd: string, projectRoot?: string): ResolvedCliCommand;

export type SafeSpawnOptions = SpawnOptions & {
  /** Override the project root used to resolve local npm shims (pi, tsx). */
  projectRoot?: string;
  /** Test seam -- internal. Production callers must not set this. */
  _spawn?: (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess;
};

export function safeSpawn(cmd: string, args?: string[], opts?: SafeSpawnOptions): ChildProcess;
