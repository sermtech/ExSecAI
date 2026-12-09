"""
Batched, rate-limit-aware execution of googleapiclient requests.

One place for the two things every sync needs: put many calls in one HTTP
round trip (Google recommends at most 50 per batch), and back off on rate
limits instead of failing the whole sync.
"""

import random
import time
from collections import deque

from googleapiclient.errors import HttpError

BATCH_SIZE = 50
MAX_TRIES = 5
RATE_LIMIT_REASONS = ("rateLimitExceeded", "userRateLimitExceeded")


def status_of(exc):
    """HTTP status of an HttpError, else None."""
    if isinstance(exc, HttpError):
        return exc.resp.status
    return None


def is_retryable(exc):
    """429, 5xx, and 403 rate-limit errors are worth retrying; nothing else is."""
    status = status_of(exc)
    if status is None:
        return False
    if status == 429 or status >= 500:
        return True
    if status == 403:
        return any(reason in str(exc) for reason in RATE_LIMIT_REASONS)
    return False


def _sleep_backoff(attempt):
    time.sleep(min(32.0, 2 ** attempt) + random.random())


def execute(request):
    """request.execute() with exponential backoff on retryable errors."""
    for attempt in range(MAX_TRIES):
        try:
            return request.execute()
        except Exception as exc:
            if not is_retryable(exc) or attempt == MAX_TRIES - 1:
                raise
            _sleep_backoff(attempt)


def batch_execute(service, requests, missing_ok=False, pass_through=()):
    """Run requests in batches of BATCH_SIZE; return results in input order.

    Retryable failures are retried (only the failed calls). A 404 becomes None
    when missing_ok, so a message deleted between list and get is just gone.
    An error whose status is in pass_through is returned in place of the result
    (e.g. 410 for one calendar's expired sync token). Any other error raises.
    """
    results = [None] * len(requests)
    pending = list(range(len(requests)))
    for attempt in range(MAX_TRIES):
        retry = []
        for start in range(0, len(pending), BATCH_SIZE):
            chunk = pending[start:start + BATCH_SIZE]
            errors = {}

            def callback(request_id, response, exception, _errors=errors):
                index = int(request_id)
                if exception is None:
                    results[index] = response
                else:
                    _errors[index] = exception

            batch = service.new_batch_http_request(callback=callback)
            for index in chunk:
                batch.add(requests[index], request_id=str(index))
            batch.execute()

            for index, exc in errors.items():
                if missing_ok and status_of(exc) == 404:
                    continue
                if status_of(exc) in pass_through:
                    results[index] = exc
                    continue
                if is_retryable(exc) and attempt < MAX_TRIES - 1:
                    retry.append(index)
                    continue
                raise exc
        if not retry:
            return results
        pending = retry
        _sleep_backoff(attempt)
    return results


class QuotaPacer:
    """Keeps one process under a per-user quota budget (units per rolling minute).

    Gmail allows 6,000 units per user per minute; pacing below that avoids the
    429s instead of reacting to them.
    """

    def __init__(self, units_per_minute, clock=time.monotonic, sleep=time.sleep):
        self.limit = units_per_minute
        self.clock = clock
        self.sleep = sleep
        self.spent = deque()

    def spend(self, units):
        if units > self.limit:
            raise ValueError("A single spend of %d units exceeds the %d/min budget"
                             % (units, self.limit))
        while True:
            now = self.clock()
            while self.spent and now - self.spent[0][0] >= 60:
                self.spent.popleft()
            used = sum(u for _, u in self.spent)
            if used + units <= self.limit:
                self.spent.append((now, units))
                return
            self.sleep(60 - (now - self.spent[0][0]) + 0.05)
