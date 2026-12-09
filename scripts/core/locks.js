import fs from 'fs';
import path from 'path';
import os from 'os';
import { execSync } from 'child_process';

export function isProcessAlive(pid) {
    try {
        if (process.platform === 'win32') {
            const output = execSync(`tasklist /FI "PID eq ${pid}"`, {stdio: 'pipe', windowsHide: true}).toString();
            return output.includes(String(pid));
        } else {
            return fs.existsSync(`/proc/${pid}`);
        }
    } catch {
        return false;
    }
}

/**
 * Clean up stale lock files (configurable TTL + process validation + heartbeat stale detection).
 * Runs on startup and periodically via lock watchdog.
 * @param {string} memoryDir
 * @param {function} getAdvancedSetting
 */
export function cleanupStaleLocks(memoryDir, getAdvancedSetting) {
    const lockTtlMs = getAdvancedSetting('per_task_lock_ttl_minutes', 60) * 60 * 1000;
    const heartbeatStaleMs = getAdvancedSetting('lock_heartbeat_stale_minutes', 5) * 60 * 1000;
    const locksDir = path.join(memoryDir, 'locks');

    if (!fs.existsSync(locksDir)) return;

    try {
        const files = fs.readdirSync(locksDir);
        let cleaned = 0;
        for (const file of files) {
            if (!file.endsWith('.lock')) continue;

            const lockPath = path.join(locksDir, file);
            try {
                const content = fs.readFileSync(lockPath, 'utf8').trim();
                const [pidStr] = content.split(':');
                const pid = parseInt(pidStr);

                const stat = fs.statSync(lockPath);
                const ageMs = Date.now() - stat.mtimeMs;

                let shouldClean = false;
                let reason = '';

                // Clean up if process is dead
                if (!isProcessAlive(pid)) {
                    shouldClean = true;
                    reason = `PID ${pid} not alive`;
                }
                // Clean up if lock exceeds TTL
                else if (ageMs > lockTtlMs) {
                    shouldClean = true;
                    reason = `${(ageMs / 1000 / 60).toFixed(1)} min old (exceeds TTL)`;
                }
                // Enhanced: PID alive but heartbeat stale = stuck process
                else if (ageMs > heartbeatStaleMs) {
                    shouldClean = true;
                    reason = `PID ${pid} alive but heartbeat stale (${(ageMs / 1000 / 60).toFixed(1)} min without update)`;
                    // Kill the stuck process
                    try {
                        if (process.platform === 'win32') {
                            execSync(`taskkill /PID ${pid} /F`, { timeout: 5000, stdio: 'pipe', windowsHide: true });
                        } else {
                            process.kill(pid, 'SIGKILL');
                        }
                        console.log(`[Lock] Killed stuck process PID ${pid} for lock: ${file}`);
                    } catch (killErr) {
                        // Process may have exited between check and kill
                        console.log(`[Lock] Could not kill PID ${pid}: ${killErr.message}`);
                    }
                }

                if (shouldClean) {
                    fs.unlinkSync(lockPath);
                    console.log(`[Lock] Removed stale lock: ${file} (${reason})`);
                    cleaned++;
                }
            } catch (e) {
                // Lock may be in use, skip
            }
        }
        if (cleaned > 0) {
            console.log(`[Lock] Cleanup: removed ${cleaned} stale lock(s)`);
        }
    } catch (e) {
        console.log(`[Warning] Failed to cleanup stale locks: ${e.message}`);
    }
}

/**
 * Per-task locking with heartbeat (Pre-Step 0: Critical Fix + heartbeat enhancement).
 * The returned release function MUST be called to stop the heartbeat interval.
 * @param {string} taskPath
 * @param {string} memoryDir
 * @param {function} [getAdvancedSetting] - Optional settings reader for heartbeat config
 * @returns {Promise<function>} Release function (also stops heartbeat)
 */
export async function acquireTaskLock(taskPath, memoryDir, getAdvancedSetting) {
    const normalizedPath = path.normalize(taskPath);
    const locksDir = path.join(memoryDir, 'locks');
    const lockPath = taskLockPath(taskPath, memoryDir);
    const lockContent = `${process.pid}:${Date.now()}`;
    const maxRetries = 5;
    let retryCount = 0;

    // Heartbeat interval: 2 minutes (touches lock file mtime)
    const HEARTBEAT_INTERVAL_MS = 2 * 60 * 1000;

    return new Promise((resolve) => {
        fs.mkdirSync(locksDir, { recursive: true });

        const tryAcquire = () => {
            try {
                fs.writeFileSync(lockPath, lockContent, { flag: 'wx' });
                console.log(`[Lock] Acquired lock for ${path.basename(normalizedPath)}`);

                // Start heartbeat: touch lock file every 2 minutes to prove liveness
                const heartbeatInterval = setInterval(() => {
                    try {
                        const now = new Date();
                        fs.utimesSync(lockPath, now, now);
                    } catch {
                        // Lock file may have been removed externally, stop heartbeat
                        clearInterval(heartbeatInterval);
                    }
                }, HEARTBEAT_INTERVAL_MS);

                resolve(Object.assign(() => {
                    clearInterval(heartbeatInterval);
                    try {
                        fs.unlinkSync(lockPath);
                        console.log(`[Lock] Released lock for ${path.basename(normalizedPath)}`);
                    } catch { /* already released */ }
                }, { acquired: true }));
            } catch (err) {
                retryCount++;

                // Check if lock is held by a dead process
                try {
                    const content = fs.readFileSync(lockPath, 'utf8').trim();
                    const [pidStr] = content.split(':');
                    const lockPid = parseInt(pidStr);

                    if (!isProcessAlive(lockPid)) {
                        console.warn(`[Lock] Breaking stale lock for ${path.basename(normalizedPath)} (PID ${lockPid} not alive)`);
                        fs.unlinkSync(lockPath);
                        tryAcquire(); // Retry immediately
                        return;
                    }
                } catch { /* ignore, will retry */ }

                // Max retries exceeded
                if (retryCount >= maxRetries) {
                    console.error(`[Lock] FAILED to acquire lock for ${path.basename(normalizedPath)} after ${maxRetries} attempts`);
                    // `acquired: false` lets the caller decide: an agent wake never runs
                    // without its lock (core/task-claim.js), an ordinary task still may.
                    resolve(Object.assign(() => {
                        // Fallback release function that does nothing
                        console.warn(`[Lock] Proceeding without lock for ${path.basename(normalizedPath)}`);
                    }, { acquired: false }));
                    return;
                }

                // Retry after delay
                setTimeout(tryAcquire, 500);
            }
        };
        tryAcquire();
    });
}

/**
 * Where a task's lock file is: MEMORY/locks/<task file name>.lock. The ONE definition
 * (acquireTaskLock, and every reader of "is this task running in a live process").
 * @param {string} taskPath @param {string} memoryDir
 */
export function taskLockPath(taskPath, memoryDir) {
    return path.join(memoryDir, 'locks', path.basename(path.normalize(taskPath)) + '.lock');
}

/**
 * The PID in a task-lock file's text (`<pid>:<time>`), or null when it holds none.
 * @param {string} lockText
 * @returns {number | null}
 */
export function lockPidOf(lockText) {
    const pid = parseInt(String(lockText).trim().split(':')[0], 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
}

/**
 * Clean up all lock files and exit (for signal handlers).
 * @param {string} signal
 * @param {string} memoryDir
 */
export function cleanupAndExit(signal, memoryDir) {
    console.log(`[Supervisor] Received ${signal}, cleaning up...`);
    const locksDir = path.join(memoryDir, 'locks');
    try {
        if (fs.existsSync(locksDir)) {
            const files = fs.readdirSync(locksDir);
            for (const file of files) {
                try { fs.unlinkSync(path.join(locksDir, file)); } catch { }
            }
            if (files.length > 0) console.log(`[Lock] Cleaned up ${files.length} lock files on exit`);
        }
    } catch { }
    process.exit(0);
}

/**
 * An exclusive lock on ONE FILE, for a cross-process read-modify-write.
 *
 * `acquireTaskLock` above is built for the supervisor: it retries five times and
 * then PROCEEDS WITHOUT THE LOCK, which is right for "do not run the same task
 * twice" and wrong here, where the point of holding the lock is that nobody else
 * writes. So this one FAILS FAST: it waits up to `timeoutMs` and then throws,
 * naming the file and the holder.
 *
 * The lock is a file created with the exclusive `wx` flag, holding `pid:time`. A
 * lock whose pid is no longer alive is broken (a crashed run must not wedge the
 * table forever); a lock held by a LIVE process is never broken, however old --
 * a writer that is merely slow is not a dead one, and a timeout is the honest
 * answer. Breaking re-reads the file first, so a lock another waiter has just
 * taken over is not deleted from under it; a race that narrow between two
 * waiters that both found the same corpse remains possible and is accepted.
 *
 * @param {string} lockPath - the lock file to create; its folder must exist
 * @param {{ timeoutMs?: number, pollMs?: number }} [options]
 * @returns {Promise<() => void>} release; call it in a `finally`
 */
export async function acquireFileLock(lockPath, { timeoutMs = 10_000, pollMs = 25 } = {}) {
    const content = `${process.pid}:${Date.now()}`;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        try {
            fs.writeFileSync(lockPath, content, { flag: 'wx' });
            return () => {
                // Only remove OUR lock: if it was broken and retaken, the file is someone else's.
                try {
                    if (fs.readFileSync(lockPath, 'utf8') === content) fs.unlinkSync(lockPath);
                } catch { /* already gone */ }
            };
        } catch (err) {
            if (err.code !== 'EEXIST') throw err;
        }

        let holder = null;
        try {
            holder = fs.readFileSync(lockPath, 'utf8');
        } catch {
            continue; // released between our create and our read: try again at once
        }
        const holderPid = parseInt(holder.split(':')[0], 10);
        if (Number.isInteger(holderPid) && !isProcessAlive(holderPid)) {
            try {
                if (fs.readFileSync(lockPath, 'utf8') === holder) fs.unlinkSync(lockPath);
            } catch { /* someone else broke it first */ }
            continue;
        }
        if (Date.now() >= deadline) {
            throw new Error(
                `could not lock ${lockPath} within ${timeoutMs}ms: held by ${holder.trim() || 'an unknown holder'} ` +
                '(pid:started-at). Another run is writing the same file; if that process is gone, delete the lock file.',
            );
        }
        await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
}

// ---- Index writer lease (memory index single-writer election) ----

/** File name, under MEMORY/, of the memory index writer lease. */
export const INDEX_WRITER_LOCK_NAME = '.index-writer.lock';
/** How often the holder re-stamps `heartbeatAt`. */
export const INDEX_LEASE_HEARTBEAT_MS = 10_000;
/** A lease whose `heartbeatAt` is older than this is dead, whatever its pid says. */
export const INDEX_LEASE_STALE_MS = 30_000;

function indexLeasePath(memoryDir) {
    return path.join(memoryDir, INDEX_WRITER_LOCK_NAME);
}

/**
 * Write `record` to `lockPath` atomically (temp file + rename). Windows can
 * refuse a rename over a file another process is reading for a few
 * milliseconds (EPERM/EBUSY), so that one case is retried briefly; any other
 * error surfaces.
 */
function writeLeaseAtomic(lockPath, record) {
    const tmp = `${lockPath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(tmp, JSON.stringify(record), 'utf8');
    for (let attempt = 0; ; attempt++) {
        try {
            fs.renameSync(tmp, lockPath);
            return;
        } catch (err) {
            if ((err.code === 'EPERM' || err.code === 'EBUSY') && attempt < 20) {
                const until = Date.now() + 10;
                while (Date.now() < until) { /* short busy wait; this is a sync helper */ }
                continue;
            }
            try { fs.unlinkSync(tmp); } catch { /* already gone */ }
            throw err;
        }
    }
}

/**
 * Read the index writer lease.
 *
 * `alive` is decided by HEARTBEAT AGE, never by pid: pids are reused on
 * Windows, so a dead writer's pid can name an unrelated live process.
 *
 * @param {string} memoryDir
 * @param {{ staleMs?: number }} [options]
 * @returns {{ alive: boolean, owner: string, pid: number, host: string,
 *   startedAt: number, heartbeatAt: number, ageMs: number, token: string } | null}
 *   null when no lease file exists (or it is unreadable garbage).
 */
export function readIndexWriterLease(memoryDir, { staleMs = INDEX_LEASE_STALE_MS } = {}) {
    let data;
    try {
        data = JSON.parse(fs.readFileSync(indexLeasePath(memoryDir), 'utf8'));
    } catch {
        return null;
    }
    if (!data || typeof data !== 'object' || !Number.isFinite(data.heartbeatAt)) return null;
    const ageMs = Date.now() - data.heartbeatAt;
    return {
        alive: ageMs <= staleMs,
        owner: String(data.owner ?? ''),
        pid: data.pid,
        host: data.host,
        startedAt: data.startedAt,
        heartbeatAt: data.heartbeatAt,
        ageMs,
        token: data.token,
    };
}

/**
 * Acquire the memory index writer lease: `MEMORY/.index-writer.lock` holding
 * `{ pid, host, startedAt, heartbeatAt, owner, token }`.
 *
 * Succeeds when no lease exists or the existing one's heartbeat is older than
 * `staleMs`; otherwise THROWS (`err.code === 'INDEX_WRITER_HELD'`, `err.holder`
 * = the readIndexWriterLease result) -- fail fast, no waiting. The holder
 * re-stamps `heartbeatAt` every `heartbeatMs`; if a heartbeat finds the file
 * now carries someone else's token the lease is LOST (`isHeld()` turns false
 * and `onLost` fires) and the heartbeat stops.
 *
 * Takeover of a stale lease is a rename over the corpse followed by a
 * read-back after a short settle, so two contenders that both saw the same
 * corpse cannot both believe they won: the loser reads the winner's token.
 * The heartbeat interval is unref'd -- it never keeps a process alive.
 *
 * @param {string} memoryDir - must be the MEMORY dir (created if missing)
 * @param {string} owner - human-readable owner label (shown to readers)
 * @param {{ heartbeatMs?: number, staleMs?: number, onLost?: () => void }} [options]
 * @returns {{ release: () => void, isHeld: () => boolean, token: string }}
 */
export function acquireIndexWriterLease(memoryDir, owner, {
    heartbeatMs = INDEX_LEASE_HEARTBEAT_MS,
    staleMs = INDEX_LEASE_STALE_MS,
    onLost = undefined,
} = {}) {
    fs.mkdirSync(memoryDir, { recursive: true });
    const lockPath = indexLeasePath(memoryDir);

    const existing = readIndexWriterLease(memoryDir, { staleMs });
    if (existing && existing.alive) {
        const err = new Error(
            `memory index writer lease is held by ${existing.owner || 'an unknown owner'} `
            + `(pid ${existing.pid} on ${existing.host}, heartbeat ${Math.round(existing.ageMs)}ms ago): ${lockPath}`,
        );
        err.code = 'INDEX_WRITER_HELD';
        err.holder = existing;
        throw err;
    }

    const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const startedAt = Date.now();
    const stamp = () => ({
        pid: process.pid,
        host: os.hostname(),
        startedAt,
        heartbeatAt: Date.now(),
        owner,
        token,
    });
    const ours = () => readIndexWriterLease(memoryDir, { staleMs: Infinity })?.token === token;

    writeLeaseAtomic(lockPath, stamp());
    // Settle, then confirm nobody renamed over us in the same instant.
    const settleUntil = Date.now() + 25;
    while (Date.now() < settleUntil) { /* sync settle so the API stays synchronous */ }
    if (!ours()) {
        const winner = readIndexWriterLease(memoryDir, { staleMs });
        const err = new Error(`memory index writer lease was taken by ${winner?.owner || 'another process'} during acquire: ${lockPath}`);
        err.code = 'INDEX_WRITER_HELD';
        err.holder = winner;
        throw err;
    }

    let held = true;
    const timer = setInterval(() => {
        try {
            if (!ours()) throw new Error('lease token replaced');
            writeLeaseAtomic(lockPath, stamp());
        } catch {
            held = false;
            clearInterval(timer);
            if (onLost) { try { onLost(); } catch { /* caller's problem */ } }
        }
    }, heartbeatMs);
    timer.unref();

    return {
        token,
        isHeld: () => held,
        release: () => {
            if (!held) return;
            held = false;
            clearInterval(timer);
            // Only remove OUR lease: a takeover after we went stale is someone else's file.
            try { if (ours()) fs.unlinkSync(lockPath); } catch { /* already gone */ }
        },
    };
}
