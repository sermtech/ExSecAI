// Parent process for the orphan test: starts a proxy over the fake host, prints the
// child's pid, then idles until it is killed.
import { MemoryIndexProxy } from '../../scripts/core/memory-index-proxy.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const hostPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-memory-host.js');
const proxy = new MemoryIndexProxy('unused', { hostPath, log: () => {} });
const r = await proxy.search('ok');
console.log(`CHILD_PID=${r.pid}`);
setInterval(() => {}, 1000);
