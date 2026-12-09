"""Local expansion of Google Calendar recurring events.

The local store keeps one calendar's events exactly as
``events.list(singleEvents=False, showDeleted=True)`` returns them: series
(with ``recurrence``), exceptions (``recurringEventId`` + ``originalStartTime``;
``status=cancelled`` means a removed instance), one-offs, and cancelled rows.
``expand`` turns them into what ``events.list(singleEvents=True, timeMin,
timeMax)`` would return. Pure: no I/O.

Google semantics this relies on, each measured against the live API with
tests/live_calendar_golden.py (2026-10-26):
- Instance id: ``<base>_<UTC start YYYYMMDDTHHMMSSZ>`` for timed series,
  ``<base>_<YYYYMMDD>`` for all-day ones. ``base`` is the series id with any
  ``_R<YYYYMMDD>[T<HHMMSS>]`` split suffix removed: a "this and following"
  edit creates a series ``<base>_R<UTC start>`` whose instances keep ``<base>``.
- Window: an event is returned when start < timeMax and end > timeMin.
  All-day dates are midnights in the calendar's time zone.
- A series expands in its own ``start.timeZone`` (calendar zone if absent),
  keeping wall-clock time across DST changes.
- CAP: Google materialises at most 730 instances per recurring event, counted
  from the first instance of the whole split chain (the original series and
  every ``_R`` continuation together). Open-ended daily or weekly series
  started years ago therefore stop appearing. Cancelled instances count.
- DEVIATION FROM RFC 5545: ``FREQ=YEARLY;BYMONTHDAY=n`` without BYMONTH
  repeats only in the start month (RFC would give every month).
"""

from __future__ import annotations

import heapq
import re
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from dateutil.rrule import rrulestr, rruleset

MAX_INSTANCES = 730
_SPLIT_SUFFIX = re.compile(r"_R\d{8}(?:T\d{6})?$")
_UTC = timezone.utc


def expand(events: list[dict], calendar_tz: str, window_start: datetime, window_end: datetime) -> list[dict]:
    """Return the instances Google's singleEvents=true listing would give for the window.

    Raises ValueError (naming the event id) for a recurrence it cannot parse.
    """
    if window_start.tzinfo is None or window_end.tzinfo is None:
        raise ValueError("window_start and window_end must be timezone-aware")
    cal_zone = ZoneInfo(calendar_tz)

    chains: dict[str, list[dict]] = defaultdict(list)
    series: dict[str, dict] = {}
    exceptions: list[dict] = []
    out: list[dict] = []
    for ev in events:
        if ev.get("recurrence"):
            series[ev["id"]] = ev
            chains[_SPLIT_SUFFIX.sub("", ev["id"])].append(ev)
        elif ev.get("recurringEventId"):
            exceptions.append(ev)
        elif ev.get("status") != "cancelled" and _overlaps(ev, cal_zone, window_start, window_end):
            out.append(ev)

    overridden = {(ex["recurringEventId"], _original_key(ex)) for ex in exceptions}
    for base, members in chains.items():
        for inst in _chain_instances(base, members, cal_zone, window_start, window_end):
            if (inst["recurringEventId"], _original_key(inst)) not in overridden:
                out.append(inst)

    for ex in exceptions:
        parent = series.get(ex["recurringEventId"])
        if parent is not None and parent.get("status") == "cancelled":
            continue
        if ex.get("status") != "cancelled" and _overlaps(ex, cal_zone, window_start, window_end):
            out.append(ex)

    out.sort(key=lambda e: (_bound(e["start"], cal_zone), e["id"]))
    return out


# ---------------------------------------------------------------- time helpers

def _parse_dt(s: str) -> datetime:
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    return datetime.fromisoformat(s)


def _bound(v: dict, cal_zone: ZoneInfo) -> datetime:
    """A start/end object as an aware instant; dates are calendar-zone midnights."""
    if "dateTime" in v:
        return _parse_dt(v["dateTime"])
    return datetime.combine(date.fromisoformat(v["date"]), time(), cal_zone)


def _overlaps(ev: dict, cal_zone: ZoneInfo, ws: datetime, we: datetime) -> bool:
    return _bound(ev["start"], cal_zone) < we and _bound(ev["end"], cal_zone) > ws


def _original_key(ev: dict):
    o = ev["originalStartTime"]
    if "dateTime" in o:
        return _parse_dt(o["dateTime"]).astimezone(_UTC)
    return o["date"]


# ------------------------------------------------------------ series expansion

def _chain_instances(base: str, members: list[dict], cal_zone: ZoneInfo, ws: datetime, we: datetime):
    """Yield window instances of one split chain, honouring Google's 730-instance cap.

    Iteration starts at each member's first instance (the cap is counted from
    there) and stops at the cap or the window end, so it is bounded either way.
    """
    streams = [_occurrences(i, s, cal_zone) for i, s in enumerate(members)]
    # Anything starting before this cannot reach the window (one spare day covers DST).
    earliest = [ws - _span(s) - timedelta(days=1) for s in members]
    for n, (key, i, occ) in enumerate(heapq.merge(*streams)):
        if n >= MAX_INSTANCES or key >= we:
            return
        s = members[i]
        if key < earliest[i] or s.get("status") == "cancelled":
            continue
        inst = _instance(base, s, occ, cal_zone)
        if _overlaps(inst, cal_zone, ws, we):
            yield inst


def _occurrences(i: int, s: dict, cal_zone: ZoneInfo):
    """Yield (utc_key, member_index, occurrence) in order for one series."""
    if "date" in s["start"]:
        dtstart = datetime.combine(date.fromisoformat(s["start"]["date"]), time())  # naive dates
        for occ in _build_ruleset(s, dtstart, None, cal_zone):
            yield datetime.combine(occ.date(), time(), cal_zone), i, occ
    else:
        zone = _series_zone(s, cal_zone)
        dtstart = _parse_dt(s["start"]["dateTime"]).astimezone(zone)
        for occ in _build_ruleset(s, dtstart, zone, cal_zone):
            yield occ.astimezone(_UTC), i, occ


def _span(s: dict) -> timedelta:
    if "date" in s["start"]:
        return date.fromisoformat(s["end"]["date"]) - date.fromisoformat(s["start"]["date"])
    return _parse_dt(s["end"]["dateTime"]) - _parse_dt(s["start"]["dateTime"])


def _series_zone(s: dict, cal_zone: ZoneInfo) -> ZoneInfo:
    tz = s["start"].get("timeZone")
    return ZoneInfo(tz) if tz else cal_zone


def _instance(base: str, s: dict, occ: datetime, cal_zone: ZoneInfo) -> dict:
    inst = {k: v for k, v in s.items() if k not in ("recurrence", "id", "start", "end")}
    inst["recurringEventId"] = s["id"]
    if "date" in s["start"]:
        days = (date.fromisoformat(s["end"]["date"]) - date.fromisoformat(s["start"]["date"])).days
        d0 = occ.date()
        start = {"date": d0.isoformat()}
        end = {"date": (d0 + timedelta(days=days)).isoformat()}
        inst["id"] = f"{base}_{d0:%Y%m%d}"
    else:
        duration = _parse_dt(s["end"]["dateTime"]) - _parse_dt(s["start"]["dateTime"])  # exact
        st_utc = occ.astimezone(_UTC)
        start = {"dateTime": st_utc.astimezone(cal_zone).isoformat()}
        end = {"dateTime": (st_utc + duration).astimezone(cal_zone).isoformat()}
        if "timeZone" in s["start"]:
            start["timeZone"] = s["start"]["timeZone"]
        if "timeZone" in s["end"]:
            end["timeZone"] = s["end"]["timeZone"]
        inst["id"] = f"{base}_{st_utc:%Y%m%dT%H%M%SZ}"
    inst.update(start=start, end=end, originalStartTime=dict(start))
    return inst


# ------------------------------------------------------------ RFC 5545 parsing

def _build_ruleset(s: dict, dtstart: datetime, zone: ZoneInfo | None, cal_zone: ZoneInfo) -> rruleset:
    """Build an rruleset from the series' RRULE/RDATE/EXDATE lines.

    ``zone`` is the series zone for timed series and None for all-day ones
    (whose dtstart and dates are naive).
    """
    rs = rruleset()
    for line in s["recurrence"]:
        try:
            head, value = line.split(":", 1)
            name, *params = head.split(";")
            name = name.upper()
            if name == "RRULE":
                rs.rrule(_parse_rrule(value, dtstart, zone, cal_zone))
            elif name in ("RDATE", "EXDATE"):
                p = {k.upper(): v for k, v in (x.split("=", 1) for x in params)}
                for v in value.split(","):
                    dt = _parse_date_value(v.strip(), p, zone)
                    (rs.rdate if name == "RDATE" else rs.exdate)(dt)
            else:
                raise ValueError(f"unsupported recurrence property {name!r}")
        except ValueError as e:
            raise ValueError(f"event {s['id']}: cannot parse recurrence line {line!r}: {e}") from e
    return rs


def _parse_rrule(value: str, dtstart: datetime, zone: ZoneInfo | None, cal_zone: ZoneInfo):
    """Parse an RRULE value. UNTIL is resolved here so naive/aware forms never clash."""
    parts = [p for p in value.strip().strip(";").split(";") if p]
    keys = {p.split("=", 1)[0].upper() for p in parts}
    until_raw = next((p.split("=", 1)[1] for p in parts if p.upper().startswith("UNTIL=")), None)
    parts = [p for p in parts if not p.upper().startswith("UNTIL=")]
    if ("FREQ=YEARLY" in (p.upper() for p in parts) and "BYMONTHDAY" in keys
            and not keys & {"BYMONTH", "BYYEARDAY", "BYWEEKNO"}):
        parts.append(f"BYMONTH={dtstart.month}")  # Google pins it to the start month
    rule = rrulestr(";".join(parts), dtstart=dtstart)
    if until_raw is None:
        return rule
    return rule.replace(until=_parse_until(until_raw, zone, cal_zone))


def _parse_until(u: str, zone: ZoneInfo | None, cal_zone: ZoneInfo) -> datetime:
    if zone is None:  # all-day series: naive dates, UNTIL inclusive
        if u.endswith("Z"):
            return _utc(u).astimezone(cal_zone).replace(tzinfo=None)
        return datetime.strptime(u, "%Y%m%dT%H%M%S" if "T" in u else "%Y%m%d")
    if u.endswith("Z"):
        return _utc(u)
    if "T" in u:
        return datetime.strptime(u, "%Y%m%dT%H%M%S").replace(tzinfo=zone)
    # date-only UNTIL on a timed series: that whole local day, inclusive
    return datetime.combine(datetime.strptime(u, "%Y%m%d").date(), time(23, 59, 59), zone)


def _utc(u: str) -> datetime:
    return datetime.strptime(u, "%Y%m%dT%H%M%SZ").replace(tzinfo=_UTC)


def _parse_date_value(v: str, params: dict, zone: ZoneInfo | None) -> datetime:
    is_date = params.get("VALUE", "").upper() == "DATE" or "T" not in v
    if zone is None:  # all-day series
        if not is_date:
            raise ValueError(f"date-time value {v!r} in an all-day series")
        return datetime.strptime(v, "%Y%m%d")
    if is_date:
        raise ValueError(f"date value {v!r} in a timed series")
    if v.endswith("Z"):
        return _utc(v)
    tz = ZoneInfo(params["TZID"]) if "TZID" in params else zone
    return datetime.strptime(v, "%Y%m%dT%H%M%S").replace(tzinfo=tz)
