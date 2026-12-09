// Stand-in for scripts/core/memory-index-host.js in proxy lifecycle tests: speaks the
// same {id, method, args} -> {id, ok, value|error} protocol, with behaviour picked by
// the first argument: 'ok' (echo), 'hang' (never answer), 'crash' (exit 1),
// 'fail' (error reply), 'slow:<ms>' (answer late). With argv[3] === 'ignore-shutdown'
// a shutdown message is ignored, so the proxy has to kill this process.
const ignoreShutdown = process.argv[3] === 'ignore-shutdown';

process.on('message', (msg) => {
  if (msg.type === 'shutdown') {
    if (!ignoreShutdown) process.exit(0);
    return;
  }
  const { id, method, args } = msg;
  const mode = String(args[0] ?? 'ok');
  if (mode === 'hang') return;
  if (mode === 'crash') process.exit(1);
  if (mode === 'fail') {
    process.send({ id, ok: false, error: { name: 'FakeError', message: 'boom', stack: 'fake stack' } });
    return;
  }
  const delay = mode.startsWith('slow:') ? Number(mode.slice(5)) : 0;
  setTimeout(() => process.send({ id, ok: true, value: { method, args, pid: process.pid, set: new Set([1, 2]) }, state: { filesIndexed: 7 } }), delay);
});
process.on('disconnect', () => process.exit(0));
