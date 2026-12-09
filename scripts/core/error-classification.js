export const ERROR_TYPES = {
    TIMEOUT: 'timeout',
    RATE_LIMIT: 'rate_limit',
    AUTH_ERROR: 'auth_error',
    FORMAT_ERROR: 'format_error',
    SERVER_ERROR: 'server_error',
    UNKNOWN: 'unknown',
};

export function classifyError(err) {
    const msg = (err.message || '').toLowerCase();
    const statusCode = err.statusCode || err.status;

    if (msg.includes('timeout') || msg.includes('timed out') || msg.includes('deadline exceeded') || statusCode === 408) {
        return ERROR_TYPES.TIMEOUT;
    }
    if (msg.includes('rate limit') || msg.includes('quota') || msg.includes('429') || statusCode === 429) {
        return ERROR_TYPES.RATE_LIMIT;
    }
    if (msg.includes('auth') || msg.includes('unauthorized') || msg.includes('forbidden') || statusCode === 401 || statusCode === 403) {
        return ERROR_TYPES.AUTH_ERROR;
    }
    if (msg.includes('format') || msg.includes('invalid') || msg.includes('400') || statusCode === 400) {
        return ERROR_TYPES.FORMAT_ERROR;
    }
    const serverErrorMarkers = [
        '"code":500',
        '"code":502',
        '"code":503',
        '"code":504',
        'internal error encountered',
        '"status":"internal"',
        '"status":"unavailable"',
        '"status":"deadline_exceeded"',
    ];
    if (
        (typeof statusCode === 'number' && statusCode >= 500 && statusCode < 600) ||
        serverErrorMarkers.some((marker) => msg.includes(marker))
    ) {
        return ERROR_TYPES.SERVER_ERROR;
    }
    return ERROR_TYPES.UNKNOWN;
}

export function shouldRetry(errorType, attemptCount = 0) {
    switch (errorType) {
        case ERROR_TYPES.TIMEOUT:
            return attemptCount < 2;
        case ERROR_TYPES.RATE_LIMIT:
        case ERROR_TYPES.SERVER_ERROR:
            return attemptCount < 3;
        case ERROR_TYPES.AUTH_ERROR:
        case ERROR_TYPES.FORMAT_ERROR:
            return false;
        default:
            return attemptCount < 2;
    }
}

export function getBackoffMs(attemptCount, baseMs = 1000) {
    return baseMs * Math.pow(2, attemptCount);
}
