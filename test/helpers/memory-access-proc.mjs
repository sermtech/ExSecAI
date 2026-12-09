// Child-process roles for the single-writer tests (memory-index-single-writer.test.js).
// Each prints ONE json line on stdout when done; logs go to stderr where the parent
// scans them for lock/commit errors. Temp roots only.
//   reader-loop <memDir> <ms>          search in a loop through a RoutedReaderIndex
//   sync        <memDir> <label>       syncIfNoLiveWriter (what supervisor.js's pre-run hook does)
//   find        <memDir> <token> <ms>  poll a reader until a search for <token> hits
import { createRoutedReader, syncIfNoLiveWriter } from '../../scripts/core/memory-index-access.js';
import { terminateMemoryIndexWorker } from '../../scripts/core/embed-worker-client.js';

const [mode, memDir, a, b] = process.argv.slice(2);
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const errors = [];

if (mode === 'reader-loop') {
  const idx = createRoutedReader(memDir, { log: (l) => console.error(l) });
  const until = Date.now() + Number(a);
  let searches = 0;
  let hits = 0;
  while (Date.now() < until) {
    try {
      const r = await idx.search('note token roster', 5);
      searches++;
      hits += r.length;
    } catch (e) { errors.push(e.message); }
    await new Promise((r) => setTimeout(r, 100));
  }
  await idx.close();
  out({ mode, searches, hits, errors });
} else if (mode === 'sync') {
  const res = await syncIfNoLiveWriter(memDir, a, { log: (l) => console.error(l) });
  out({ mode, skipped: res.skipped, holder: res.holder?.owner ?? null });
} else if (mode === 'find') {
  const idx = createRoutedReader(memDir, { log: (l) => console.error(l) });
  const until = Date.now() + Number(b);
  let found = false;
  while (!found && Date.now() < until) {
    const r = await idx.search(a, 5);
    found = r.some((x) => String(x.text || '').includes(a));
    if (!found) await new Promise((res) => setTimeout(res, 500));
  }
  await idx.close();
  out({ mode, found });
} else {
  console.error('unknown mode', mode);
  process.exit(2);
}
try { await terminateMemoryIndexWorker(); } catch { /* none started */ }
process.exit(0);
