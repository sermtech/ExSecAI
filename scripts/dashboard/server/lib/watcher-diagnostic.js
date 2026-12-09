/**
 * One-shot diagnostic for chokidar watchers.
 * On the first 'ready' event, logs the watcher's root, tracked directory count,
 * tracked file count, and awaitWriteFinish settings, so we can see at boot
 * which watchers are expensive vs cheap.
 *
 * Idle CPU/memory investigation 2026-05-01: dashboard burned 8 cores at 100%
 * for 14 minutes during boot. This helper makes future regressions visible
 * in the dashboard log without external profiling.
 */
export function attachWatcherDiagnostic(label, watcher, awfOpts) {
  watcher.once('ready', () => {
    try {
      const watched = watcher.getWatched();
      let dirCount = 0;
      let fileCount = 0;
      for (const dir of Object.keys(watched)) {
        dirCount++;
        fileCount += watched[dir].length;
      }
      const awf = awfOpts ? `awf={stab:${awfOpts.stabilityThreshold ?? 'default'}, poll:${awfOpts.pollInterval ?? 'default'}}` : 'awf=disabled';
      console.log(`[Watcher:${label}] ready: dirs=${dirCount} files=${fileCount} ${awf}`);
    } catch (err) {
      console.warn(`[Watcher:${label}] diagnostic failed: ${err.message}`);
    }
  });
}
