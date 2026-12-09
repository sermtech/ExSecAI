/**
 * Does starting the MEMORY watcher WEDGE the process that starts it?
 *
 * The dashboard is a single Node process: if chokidar's walk starves the event
 * loop, HTTP stops answering and the web UI "won't load". This measures that
 * directly -- it stands up a real HTTP server, hits it on a fixed cadence, then
 * starts a chokidar watch over a large real directory and reports how long
 * requests took DURING the walk.
 *
 * Read-only: registers watches and reads directory entries. Writes nothing.
 * Safe to run -- a watched entry costs ~30 bytes of paged pool (measured).
 *
 * Usage: node test/manual/_freeze-probe-wedge.mjs <dirToWatch>
 */
import http from 'http';
import chokidar from 'chokidar';

const target = process.argv[2];
if (!target) throw new Error('usage: _freeze-probe-wedge.mjs <dirToWatch>');

const server = http.createServer((req, res) => res.end('ok'));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

// Fire a request every 250ms and record how long it took end to end.
const samples = [];
let phase = 'baseline';
const ping = () => new Promise((resolve) => {
  const t0 = Date.now();
  const req = http.get({ host: '127.0.0.1', port, timeout: 30000 }, (res) => {
    res.resume();
    res.on('end', () => { samples.push({ phase, ms: Date.now() - t0 }); resolve(); });
  });
  req.on('error', () => { samples.push({ phase, ms: -1 }); resolve(); });
  req.on('timeout', () => { req.destroy(); samples.push({ phase, ms: -2 }); resolve(); });
});
const pinger = setInterval(ping, 250);

// Event-loop lag sampler.
let maxLag = 0;
let last = Date.now();
const lagger = setInterval(() => {
  const now = Date.now();
  const lag = now - last - 50;
  if (lag > maxLag) maxLag = lag;
  last = now;
}, 50);

await new Promise((r) => setTimeout(r, 3000));
const baseLag = maxLag;

phase = 'walk';
maxLag = 0; last = Date.now();
const t0 = Date.now();
const watcher = chokidar.watch(target, { ignoreInitial: true, persistent: true });
await new Promise((r) => watcher.once('ready', r));
const walkMs = Date.now() - t0;
const walkLag = maxLag;

phase = 'after';
maxLag = 0; last = Date.now();
await new Promise((r) => setTimeout(r, 3000));
const afterLag = maxLag;

clearInterval(pinger);
clearInterval(lagger);

const stat = (p) => {
  const s = samples.filter((x) => x.phase === p);
  const ok = s.filter((x) => x.ms >= 0).map((x) => x.ms).sort((a, b) => a - b);
  const bad = s.length - ok.length;
  if (!ok.length) return `n=${s.length} ALL FAILED`;
  return `n=${s.length} median=${ok[Math.floor(ok.length / 2)]}ms max=${ok[ok.length - 1]}ms failed=${bad}`;
};

const watched = watcher.getWatched();
const entries = Object.values(watched).reduce((n, v) => n + v.length, 0);

console.log(`watched dir      : ${target}`);
console.log(`entries          : ${entries}`);
console.log(`walk (ready)     : ${walkMs}ms`);
console.log('');
console.log(`HTTP baseline    : ${stat('baseline')}`);
console.log(`HTTP DURING walk : ${stat('walk')}`);
console.log(`HTTP after       : ${stat('after')}`);
console.log('');
console.log(`event-loop max lag  baseline=${baseLag}ms  during=${walkLag}ms  after=${afterLag}ms`);
console.log('');
console.log('A large "DURING walk" median or any failed request means the walk');
console.log('starves the HTTP server -- i.e. the web UI would not load.');

await watcher.close();
server.close();
