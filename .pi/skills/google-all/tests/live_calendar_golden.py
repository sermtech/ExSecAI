"""Live golden check for lib.recurrence.expand (read-only).

Usage:
    uv --directory <SKILL_DIR> run python -X utf8 tests/live_calendar_golden.py ACCOUNT [DAYS=90]

For every calendar in the account's calendarList it fetches ALL raw events
(singleEvents=false, showDeleted=true, no time bounds - what the local store
holds) and Google's own expansion (singleEvents=true) for
[today 00:00 UTC, +DAYS), runs expand() on the raw events, and compares the
sets of (id, start, end, status). Only ids and times are printed, never
summaries or descriptions. Exits 1 on any difference.
"""

import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parent.parent
if str(SKILL_DIR) not in sys.path:
    sys.path.insert(0, str(SKILL_DIR))

from lib.recurrence import expand  # noqa: E402
from lib.services import get_service  # noqa: E402


def _page_all(request_fn, **kwargs):
    items, token = [], None
    while True:
        resp = request_fn(pageToken=token, **kwargs).execute()
        items.extend(resp.get("items", []))
        token = resp.get("nextPageToken")
        if not token:
            return items


def fetch_calendars(svc):
    return _page_all(svc.calendarList().list, maxResults=250, showHidden=True)


def fetch_raw(svc, cal_id):
    return _page_all(svc.events().list, calendarId=cal_id, singleEvents=False,
                     showDeleted=True, maxResults=2500)


def fetch_live(svc, cal_id, tmin, tmax):
    return _page_all(svc.events().list, calendarId=cal_id, singleEvents=True,
                     timeMin=tmin.isoformat(), timeMax=tmax.isoformat(), maxResults=2500)


def _when(v):
    return v.get("dateTime") or v.get("date")


def _norm_time(v):
    """Normalise a start/end to a comparable string: dateTime -> UTC instant, date as-is."""
    if "dateTime" in v:
        return datetime.fromisoformat(v["dateTime"]).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return v["date"]


def key(ev):
    return (ev["id"], _norm_time(ev["start"]), _norm_time(ev["end"]), ev.get("status"))


def window(days):
    now = datetime.now(timezone.utc)
    start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    return start, start + timedelta(days=days)


def compare(cal_id, raw, live, tz, start, end):
    """Return (n_live, n_expanded, missing, extra, seconds) for one calendar."""
    t0 = time.perf_counter()
    got = expand(raw, tz, start, end)
    secs = time.perf_counter() - t0
    want_keys = {key(e) for e in live}
    got_keys = {key(e) for e in got}
    return len(live), len(got), sorted(want_keys - got_keys), sorted(got_keys - want_keys), secs


def main(argv):
    if len(argv) < 2:
        print(__doc__)
        return 2
    account = argv[1]
    days = int(argv[2]) if len(argv) > 2 else 90
    svc = get_service("calendar", "v3", account)
    start, end = window(days)
    print(f"account={account} window=[{start.isoformat()}, {end.isoformat()})")
    total_diff = total_live = total_raw = 0
    cals = fetch_calendars(svc)
    for i, cal in enumerate(cals):
        raw = fetch_raw(svc, cal["id"])
        live = fetch_live(svc, cal["id"], start, end)
        n_live, n_got, missing, extra, secs = compare(cal["id"], raw, live, cal["timeZone"], start, end)
        total_live += n_live
        total_raw += len(raw)
        flag = "OK  " if not (missing or extra) else "DIFF"
        print(f"{flag} cal#{i:02d} tz={cal['timeZone']:<22} raw={len(raw):>5} live={n_live:>4} "
              f"expanded={n_got:>4} expand={secs * 1000:.1f}ms")
        for k in missing:
            print(f"     missing (Google has, expand lacks): {k}")
        for k in extra:
            print(f"     extra   (expand has, Google lacks): {k}")
        total_diff += len(missing) + len(extra)
    print(f"calendars={len(cals)} raw_rows={total_raw} live_instances={total_live} differences={total_diff}")
    return 1 if total_diff else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
