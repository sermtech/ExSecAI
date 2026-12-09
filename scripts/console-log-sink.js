// Append whatever arrives on stdin to a log file: `server 2>&1 | node console-log-sink.js <file>`.
//
// WHY THIS EXISTS: a Node child whose stdout is redirected to a FILE (`>> file`)
// gets a SyncWriteStream, so every console.log is a blocking disk write on the
// event loop (the stall log shows these blocking for up to 73 s). A PIPE gives a
// Socket, which is asynchronous. The launcher (run_dashboard.bat) therefore pipes
// the server into this sink, and the blocking file write happens in THIS process,
// where it can stall nothing but itself.
//
// Fail fast: any write error goes to stderr and exits 1.
import fs from 'node:fs';

const file = process.argv[2];
if (!file) {
  process.stderr.write('console-log-sink: usage: node console-log-sink.js <file>\n');
  process.exit(1);
}

function fail(err) {
  process.stderr.write(`console-log-sink: ${file}: ${err && err.message ? err.message : err}\n`);
  process.exit(1);
}

const out = fs.createWriteStream(file, { flags: 'a' });
out.on('error', fail);
process.stdin.on('error', fail);
// pipe() ends `out` when stdin ends; 'finish' means every byte was flushed.
out.on('finish', () => process.exit(0));
process.stdin.pipe(out);
