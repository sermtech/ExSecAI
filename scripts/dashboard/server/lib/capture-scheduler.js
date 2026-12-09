/**
 * capture-scheduler.js -- fires the optional organize and digest passes.
 *
 * Both schedules default to EMPTY, and empty means OFF. That is an owner
 * decision, not a placeholder: organizing spends money on an agent, and a
 * feature that quietly starts doing that on a machine recording all day is not
 * one a user consented to. The Captures page's Organize button is the primary
 * path; this is for people who want it to have already happened.
 *
 * Shaped after council-scheduler.js: in-memory croner jobs, rebuilt by
 * refresh() at boot and after any settings change, cron injected for tests.
 *
 * BOUNDED THREE WAYS, because this runs unattended:
 *   - only captures whose transcript has outrun their notes are touched;
 *   - at most `maxCapturesPerFire` of them per fire;
 *   - `organizeCapture` itself caps the agent calls per capture.
 * And a fire that arrives while the previous one is still running is SKIPPED,
 * not queued -- two overlapping passes would read the same watermark and append
 * the same span twice.
 */
import { Cron } from 'croner';
import fs from 'fs';
import path from 'path';
import { scheduleToCron } from '../../../core/schedule-parser.js';
import { readVoiceConfig } from '../../../core/voice-config.js';
import { listCaptures, readCapture } from './capture-store.js';
import { organizeCapture, buildDigest, organizeCeilingMs } from './capture-organizer.js';
import { createCaptureLock } from './capture-lock.js';

/** Captures organized per fire. The rest wait for the next one. */
const DEFAULT_MAX_CAPTURES_PER_FIRE = 3;

/** How far back a scheduled digest looks. One working day. */
const DIGEST_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * @param {{capturesDir: string, configDir: string,
 *          agent: {run: (p: string) => Promise<string>},
 *          cronFactory?: Function, log?: object, maxCapturesPerFire?: number}} deps
 */
export function createCaptureScheduler({
  capturesDir, configDir, agent, cronFactory, log = console, maxCapturesPerFire,
  organizeLock,
}) {
  const makeCron = cronFactory || ((expr, fn) => new Cron(expr, { protect: true }, fn));
  // SHARED with the captures router when one is supplied. The `running` flag
  // below stops this scheduler's two jobs overlapping each other; only a shared
  // lock stops a scheduled pass colliding with a user pressing Organize on the
  // same capture at that moment.
  const lock = organizeLock || createCaptureLock();
  const perFire = maxCapturesPerFire ?? DEFAULT_MAX_CAPTURES_PER_FIRE;
  let jobs = [];
  let running = false;
  /** The schedule pair the current jobs were built from. See refresh(). */
  let built = null;

  /**
   * Run one pass, or skip if one is already in flight.
   *
   * `protect: true` on the real Cron covers a job overrunning ITS OWN interval;
   * this covers the organize and digest jobs overlapping each other, which they
   * would, since a digest catches nothing up but still reads the same notes an
   * organize pass is appending to.
   */
  async function exclusive(what, fn) {
    if (running) {
      log.log?.(`[CaptureScheduler] ${what} skipped -- a pass is still running`);
      return;
    }
    running = true;
    try {
      await fn();
    } catch (err) {
      log.error?.(`[CaptureScheduler] ${what} failed: ${err.message}`);
    } finally {
      running = false;
    }
  }

  /** Captures whose transcript has outrun their notes, oldest first. */
  function lagging() {
    return listCaptures(capturesDir)
      .filter(c => organizeCeilingMs(c) > (c.organizedThroughMs ?? 0))
      .sort((a, b) => (a.startedAtMs ?? 0) - (b.startedAtMs ?? 0))
      .slice(0, perFire);
  }

  async function organizePass() {
    const targets = lagging();
    if (!targets.length) return;
    for (const listed of targets) {
      // Re-read: the previous iteration took minutes, during which the
      // transcriber may have moved this capture's watermark.
      if (!readCapture(capturesDir, listed.id)) continue;
      const result = await lock.run(listed.id,
        () => organizeCapture(capturesDir, listed.id, { agent }));
      // null means a user is organizing this one right now. SKIPPED, not queued:
      // their pass reaches the same ceiling this one would have.
      if (result === null) {
        log.log?.(`[CaptureScheduler] ${listed.id} is already being organized -- skipped`);
        continue;
      }
      log.log?.(`[CaptureScheduler] organized ${listed.id} (${result.calls} call(s))`);
    }
  }

  async function digestPass() {
    const now = Date.now();
    // buildDigest never organizes -- the organize schedule is what catches notes
    // up. A digest that organized as a side effect would make one cron entry
    // silently do the work of the other, at a cost the user did not schedule.
    const digest = await buildDigest(capturesDir, {
      agent, fromMs: now - DIGEST_WINDOW_MS, toMs: now,
    });
    if (!digest.captures.length) {
      log.log?.('[CaptureScheduler] digest skipped -- nothing captured in the window');
      return;
    }
    const dir = path.join(capturesDir, 'digests');
    fs.mkdirSync(dir, { recursive: true });
    const day = new Date(now).toISOString().slice(0, 10);
    const header = `# Digest ${day}\n\n` +
      (digest.incomplete.length ? `Incomplete: ${digest.incomplete.join('; ')}\n\n` : '');
    // Appended, not overwritten: two digests on one day are two readings of a
    // day that grew between them, and the earlier one is not wrong.
    fs.appendFileSync(path.join(dir, `digest-${day}.md`), header + digest.text.trim() + '\n');
    log.log?.(`[CaptureScheduler] digest written for ${digest.captures.length} capture(s)`);
  }

  function add(schedule, what, fn) {
    if (!schedule) return;
    const expr = scheduleToCron(schedule);
    if (!expr) {
      log.warn?.(`[CaptureScheduler] unparseable ${what} schedule "${schedule}" -- skipped`);
      return;
    }
    jobs.push(makeCron(expr, () => exclusive(what, fn)));
  }

  function stop() {
    for (const j of jobs) { try { j.stop(); } catch { /* already stopped */ } }
    jobs = [];
    built = null;
  }

  /**
   * Rebuild the jobs from the current settings, IF they changed.
   *
   * This is called on the transcription tick as well as at boot, so that
   * changing a schedule in Voice settings applies without a restart -- which
   * makes it a poll, and a poll that tore down and recreated its cron objects
   * every few minutes would be churn with no benefit.
   */
  function refresh() {
    const capture = readVoiceConfig(configDir).capture;
    // JSON, not a joined pair. Schedule strings contain spaces themselves
    // ("daily 09:00", a cron expression), so joining on a separator that can
    // appear inside them lets two DIFFERENT pairs produce the same key -- and a
    // real settings change would then be silently ignored, leaving the old jobs
    // running.
    const wanted = JSON.stringify([
      capture.organizeSchedule || '', capture.digestSchedule || '',
    ]);
    if (built === wanted) return;
    stop();
    add(capture.organizeSchedule, 'organize', organizePass);
    add(capture.digestSchedule, 'digest', digestPass);
    built = wanted;
  }

  return { refresh, stop, jobCount: () => jobs.length };
}
