// Managed CLI commands (Windows .bat launchers) controlled from the dashboard.

export interface Command {
  id: string;
  name: string;
  /** Quick form: absolute path to a .bat launched via `cmd /c`. */
  bat?: string;
  /** Advanced form: an explicit executable. */
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** Optional TCP port; when set, a listening port counts as "running" even if
   *  the dashboard did not launch the process (adopt-by-port). */
  port?: number;
  /** Launch this service automatically when the dashboard server boots. */
  autoStart?: boolean;
}

/** A command augmented with live process status (GET /api/commands). */
export interface CommandStatus extends Command {
  running: boolean;
  pid: number | null;
  /** running was detected via the port, not a PID we own -- cannot stop/restart. */
  adopted: boolean;
}

/** Payload for create/update -- id is optional on create (derived from name). */
export type CommandInput = Omit<Command, 'id'> & { id?: string };
