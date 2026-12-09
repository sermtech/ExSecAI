/**
 * Retry timing helpers for the supervisor's processTaskWithRetry loop.
 * Pure functions, no I/O -- extracted so they can be tested in isolation.
 */

/**
 * Parse a delay string like "30s", "2m", "1m30s" into milliseconds.
 * Falsy input (absent field) yields the 30000ms default.
 * A non-empty string that contains no recognizable unit throws -- fail fast.
 * @param {string} delayStr
 * @returns {number} milliseconds
 */
export function parseDelayMs(delayStr) {
    if (!delayStr) return 30000;
    const mMatch = delayStr.match(/(\d+)m/);
    const sMatch = delayStr.match(/(\d+)s/);
    let ms = 0;
    if (mMatch) ms += parseInt(mMatch[1], 10) * 60 * 1000;
    if (sMatch) ms += parseInt(sMatch[1], 10) * 1000;
    if (ms === 0) throw new Error(`parseDelayMs: unrecognized delay format "${delayStr}"`);
    return ms;
}

/**
 * Backoff delay for retry attempt N (1-based), with +/-20% jitter.
 * rand is injectable for tests (defaults to Math.random).
 * @param {string} backoffType - 'linear' | 'fixed' | anything else (exponential)
 * @param {number} baseDelayMs
 * @param {number} attempt - 1-based attempt number
 * @param {() => number} [rand]
 * @returns {number} milliseconds (rounded)
 */
export function computeBackoffMs(backoffType, baseDelayMs, attempt, rand = Math.random) {
    let delayMs;
    if (backoffType === 'linear') delayMs = baseDelayMs * attempt;
    else if (backoffType === 'fixed') delayMs = baseDelayMs;
    else delayMs = baseDelayMs * Math.pow(2, attempt - 1);
    const jitter = delayMs * 0.2 * (rand() * 2 - 1);
    return Math.round(delayMs + jitter);
}
