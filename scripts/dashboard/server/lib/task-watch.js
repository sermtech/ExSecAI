/**
 * What every chokidar watcher of TASKS/ must skip: dot-entries, node_modules,
 * and each task's `_output/` (also `_output_<n>/`) -- the DIRECTORY itself, so
 * chokidar never descends into it.
 *
 * `_output/` holds run logs and traces, appended to constantly while a task
 * runs, and nothing that lists tasks or schedules reads it. Watching it cost one
 * OS handle per file (chokidar 4, the 2026-09-17 incident) and, for the `tasks`
 * and `schedule` hub topics, a full `scanTasks` per appended log line
 * (2026-10-07). chokidar 4 takes regexes, not glob strings.
 */
/** @type {RegExp[]} */
export const TASKS_WATCH_IGNORED = [
  /(^|[/\\])\../,
  /node_modules/,
  /_output(_\d+)?([/\\]|$)/,
];
