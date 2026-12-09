/**
 * capture-media.js -- the real ffmpeg/ffprobe implementations of the seams
 * capture-transcriber.js takes as injected dependencies.
 *
 * Kept separate from the transcriber on purpose: the bookkeeping there is where
 * the silent failures live and must be testable without spawning anything, while
 * everything here is a subprocess whose behaviour is the external tool's.
 *
 * Both functions FAIL LOUD. A probe that cannot read a duration must not return
 * a guess -- the transcriber uses that number to place every word in the segment
 * on the capture's timeline, so a wrong one is worse than a missing one, which
 * is simply retried next tick.
 */
import { spawn } from 'child_process';

/** A media call that hangs would stall the whole tick, so both are bounded. */
const PROBE_TIMEOUT_MS = 30_000;
const DECODE_TIMEOUT_MS = 120_000;

const SAMPLE_RATE = 16000;

/**
 * Run a command, resolving with stdout as a Buffer. Rejects on a non-zero exit,
 * a spawn failure, or the timeout, with stderr in the message -- ffmpeg explains
 * itself there and swallowing it makes every failure look the same.
 *
 * NOT the same helper as the ones in youtube-executor.js / youtube-fetchers.js /
 * youtube-account.js, and not mergeable with them: those shell through
 * `cmd.exe /c` and accumulate stdout as a STRING, either of which would ruin
 * this. `decodeWindow` reads raw PCM off stdout, so string decoding corrupts
 * every window; and a media call has to be bounded, which none of them are.
 */
function run(bin, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { windowsHide: true });
    const out = [];
    const err = [];
    let settled = false;

    const timer = setTimeout(() => {
      settled = true;
      try { proc.kill('SIGKILL'); } catch { /* already gone */ }
      reject(new Error(`${bin} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    proc.stdout.on('data', (d) => out.push(d));
    proc.stderr.on('data', (d) => err.push(d));
    proc.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`${bin} failed to start: ${e.message}`));
    });
    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`${bin} exited ${code}: ${Buffer.concat(err).toString().slice(-400)}`));
        return;
      }
      // BOTH streams. ffmpeg writes media to stdout and everything it has to
      // SAY -- including the `time=` progress the duration is read from -- to
      // stderr, so a helper that returned only stdout could not measure.
      resolve({ stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString() });
    });
  });
}

/**
 * The decoded duration of one recorded segment, in milliseconds.
 *
 * `-f null` decodes the whole stream rather than reading a container header,
 * which matters here: a segment is a live MediaRecorder capture with no Cues and
 * no duration field, so the header cannot answer. This is the only reliable
 * figure.
 *
 * `opts.fromMs` MEASURES ONLY WHAT IS NEW, and it exists because that decode is
 * not free. An open segment is re-probed on every tick while it grows, and real
 * speech decodes at about 300x realtime -- an 84-minute recording takes 17
 * seconds, and PROBE_TIMEOUT_MS (30s) becomes a wall at roughly two and a half
 * hours, past which a long recording could never be measured again. Seeking to
 * the last known duration and adding what remains makes the cost flat (about a
 * second) whatever the total length.
 *
 * It is EXACT, not an approximation, and that was verified against a real
 * 84-minute recording rather than assumed: a full decode reported 5,058,490 ms,
 * and seeking to 4,000 s and to 5,000 s each reproduced that total to the
 * millisecond, in 3,958 ms and 845 ms against the full probe's 16,963 ms.
 * `-ss` before `-i` seeks by cluster, so a landing point slightly before the
 * request would OVER-count; the caller refuses any result that would shorten a
 * segment, and `test/capture-media.test.js` pins the agreement across offsets.
 *
 * @param {string} file
 * @param {{fromMs?: number}} [opts]
 * @returns {Promise<number>}
 */
export async function probeDurationMs(file, opts = {}) {
  // A FULL DECODE, not a header read, and the distinction is the whole function.
  //
  // MediaRecorder writes to a non-seekable sink, so ffmpeg can never go back and
  // patch the container header: a live segment reports its duration as N/A. An
  // earlier version of this used `ffprobe -show_entries format=duration:
  // stream=duration` and worked in every test, because every fixture had been
  // encoded to a FILE PATH -- seekable, therefore carrying a Duration element.
  // Against a real recording it threw, and the consequence was not a visible
  // error: an unmeasured segment is never planned, so its watermark never
  // advances, retention holds its audio forever and organizing never starts.
  //
  // Decoding to null is slower and always right. Verified against both shapes in
  // test/capture-media.test.js, which builds the non-seekable one deliberately.
  const fromMs = Math.max(0, Math.floor(opts.fromMs ?? 0));
  // `-ss` BEFORE `-i` -- the fast input seek, the same form decodeWindow uses.
  // ffmpeg then reports `time=` relative to the seek point, so what comes back
  // is the audio REMAINING and the offset has to be added on.
  const args = fromMs > 0
    ? ['-v', 'info', '-ss', (fromMs / 1000).toFixed(3), '-i', file, '-f', 'null', '-']
    : ['-v', 'info', '-i', file, '-f', 'null', '-'];

  let out;
  try {
    out = await run('ffmpeg', args, PROBE_TIMEOUT_MS);
  } catch (err) {
    // ffmpeg reports progress on stderr, which `run` folds into the rejection
    // message on a non-zero exit -- so a genuine decode failure and a usable
    // measurement are told apart by the exit code, not by parsing.
    throw new Error(`could not measure ${file}: ${err.message}`);
  }

  const text = out.stderr;
  const matches = [...text.matchAll(/time=(\d+):(\d{2}):(\d{2})\.(\d{1,3})/g)];
  const last = matches[matches.length - 1];
  if (!last) {
    // Seeking to or past the end decodes nothing and ffmpeg reports no time at
    // all. That is not a failure when we asked to start there: it means the
    // segment has not grown, and its known duration still stands.
    if (fromMs > 0) return fromMs;
    throw new Error(`ffmpeg reported no duration for ${file}`);
  }
  const [, h, m, s, frac] = last;
  const ms = ((Number(h) * 3600) + (Number(m) * 60) + Number(s)) * 1000
    + Number(frac.padEnd(3, '0'));
  const total = fromMs + ms;
  if (!(total > 0)) throw new Error(`ffmpeg measured ${file} as empty`);
  return total;
}

/**
 * Decode one window of a segment to the raw PCM the worker expects: 16 kHz mono
 * signed 16-bit little-endian, headerless.
 *
 * `-ss` before `-i` seeks by keyframe and is fast; for opus in webm that is
 * accurate enough, and the transcriber's timestamps are relative to the window
 * start it asked for, so a small seek error shifts a window rather than
 * scrambling it.
 *
 * @param {string} file
 * @param {number} startMs
 * @param {number} endMs
 * @returns {Promise<Buffer>}
 */
export async function decodeWindow(file, startMs, endMs) {
  const { stdout: pcm } = await run('ffmpeg', [
    '-v', 'error',
    '-ss', (startMs / 1000).toFixed(3),
    '-t', ((endMs - startMs) / 1000).toFixed(3),
    '-i', file,
    '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE),
    '-f', 's16le', '-',
  ], DECODE_TIMEOUT_MS);

  if (pcm.length === 0) {
    throw new Error(`ffmpeg decoded no audio for ${file} at ${startMs}-${endMs}ms`);
  }
  return pcm;
}
