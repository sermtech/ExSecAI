"""
Calendar in the local store: per-calendar sync tokens, local recurrence expansion.

Events are stored as Google returns them with singleEvents=false (series,
exceptions, one-offs, cancelled entries), because a sync token cannot be
combined with a time window and expanded series run to the year 2099.
Reads expand the window locally with lib.recurrence.
"""

import json
import time
from datetime import datetime, time as dtime, timedelta, timezone

from lib import store
from lib.gapi import batch_execute, execute, status_of

SERVICE = "calendar"
PAGE_SIZE = 2500
TOKENLESS_AFTER = 2
# Calendars that rarely change or that the user does not display sync at most
# this often; the ones shown in Google Calendar sync on every read.
SLOW_SYNC_SECONDS = 1800
# Google's public holiday calendars and ICS subscriptions (which Google itself
# refreshes only every few hours).
SLOW_ID_SUFFIXES = ("group.v.calendar.google.com", "import.calendar.google.com")


class CalendarApi:
    """The Calendar calls the store makes."""

    def __init__(self, service):
        self.service = service

    def _list_request(self, page_token=None):
        params = {"maxResults": 250, "showHidden": True}
        if page_token:
            params["pageToken"] = page_token
        return self.service.calendarList().list(**params)

    def _events_request(self, calendar_id, sync_token, page_token=None):
        params = {"calendarId": calendar_id, "singleEvents": False, "showDeleted": True,
                  "maxResults": PAGE_SIZE}
        if sync_token:
            params["syncToken"] = sync_token
        if page_token:
            params["pageToken"] = page_token
        return self.service.events().list(**params)

    def changes(self, tokens, with_calendar_list=False):
        """{calendar_id: (events, next_sync_token)}, or None for a 410 (token expired).

        tokens: {calendar_id: sync_token or None}. First pages share one batch.
        with_calendar_list: the calendar list rides in the same batch, and the
        return value is (calendars, found).
        """
        ids = list(tokens)
        requests = [self._events_request(i, tokens[i]) for i in ids]
        if with_calendar_list:
            requests.append(self._list_request())
        first = batch_execute(self.service, requests, pass_through=(410,)) if requests else []
        calendars = None
        if with_calendar_list:
            listing = first.pop()
            calendars = list(listing.get("items", []) or [])
            while listing.get("nextPageToken"):
                listing = execute(self._list_request(listing["nextPageToken"]))
                calendars.extend(listing.get("items", []) or [])
        found = {}
        for calendar_id, response in zip(ids, first):
            if status_of(response) == 410:
                found[calendar_id] = None
                continue
            events = list(response.get("items", []) or [])
            while response.get("nextPageToken"):
                response = execute(self._events_request(
                    calendar_id, tokens[calendar_id], response["nextPageToken"]))
                events.extend(response.get("items", []) or [])
            found[calendar_id] = (events, response.get("nextSyncToken"))
        return (calendars, found) if with_calendar_list else found


def _when(part):
    part = part or {}
    return part.get("dateTime") or part.get("date")


def _store_events(conn, calendar_id, events):
    for event in events:
        conn.execute(
            """INSERT INTO cal_events(calendar_id, id, status, summary, start, end,
                   recurring_event_id, updated, raw) VALUES (?,?,?,?,?,?,?,?,?)
               ON CONFLICT(calendar_id, id) DO UPDATE SET status=excluded.status,
                   summary=excluded.summary, start=excluded.start, end=excluded.end,
                   recurring_event_id=excluded.recurring_event_id,
                   updated=excluded.updated, raw=excluded.raw""",
            (calendar_id, event["id"], event.get("status"), event.get("summary", ""),
             _when(event.get("start")), _when(event.get("end")),
             event.get("recurringEventId"), event.get("updated"), json.dumps(event)))


def is_slow(calendar_id, selected):
    """Synced at most every SLOW_SYNC_SECONDS instead of on every read."""
    return not selected or calendar_id.endswith(SLOW_ID_SUFFIXES)


def incremental(conn, api, now=time.time):
    """Bring the calendars that are due up to date. Runs inside store.freshen's transaction.

    One batch carries the calendar list and every due calendar's changes.
    """
    started = now()
    extra = store.get_state(conn, SERVICE)["extra"]
    synced_at = extra.get("calendar_synced_at", {})
    # Some calendars reject every sync token, even one issued a second earlier
    # (measured 2026-10-26 on two holiday calendars; 3/3 each).
    # After TOKENLESS_AFTER rejections in a row they are fetched in full in the
    # first batch, instead of paying a 410 round trip on every sync.
    tokenless = set(extra.get("tokenless", []))
    failures = extra.get("token_failures", {})

    known = {row["id"]: row for row in conn.execute(
        "SELECT id, sync_token, selected FROM cal_calendars")}
    due = [calendar_id for calendar_id, row in known.items()
           if not is_slow(calendar_id, row["selected"])
           or started - synced_at.get(calendar_id, 0) >= SLOW_SYNC_SECONDS]
    tokens = {calendar_id: None if calendar_id in tokenless else known[calendar_id]["sync_token"]
              for calendar_id in due}
    calendars, results = api.changes(tokens, with_calendar_list=True)

    live = [c["id"] for c in calendars]
    for calendar_id in set(known) - set(live):
        conn.execute("DELETE FROM cal_events WHERE calendar_id=?", (calendar_id,))
        conn.execute("DELETE FROM cal_calendars WHERE id=?", (calendar_id,))
        results.pop(calendar_id, None)
    for c in calendars:
        conn.execute(
            """INSERT INTO cal_calendars(id, summary, access_role, is_primary, selected,
                   time_zone, raw) VALUES (?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET summary=excluded.summary,
                   access_role=excluded.access_role, is_primary=excluded.is_primary,
                   selected=excluded.selected, time_zone=excluded.time_zone, raw=excluded.raw""",
            (c["id"], c.get("summaryOverride") or c.get("summary", ""), c.get("accessRole"),
             int(bool(c.get("primary"))), int(bool(c.get("selected"))), c.get("timeZone"),
             json.dumps(c)))

    expired = [calendar_id for calendar_id, result in results.items() if result is None]
    for calendar_id, result in results.items():
        if result is None:
            failures[calendar_id] = failures.get(calendar_id, 0) + 1
            if failures[calendar_id] >= TOKENLESS_AFTER:
                tokenless.add(calendar_id)
        elif tokens[calendar_id] is not None:
            failures.pop(calendar_id, None)
    new = [calendar_id for calendar_id in live if calendar_id not in known]
    full = expired + new
    if full:
        results.update(api.changes({calendar_id: None for calendar_id in full}))

    for calendar_id, result in results.items():
        if result is None:
            raise RuntimeError("Calendar %s rejected a full sync with 410" % calendar_id)
        events, sync_token = result
        if tokens.get(calendar_id) is None or calendar_id in expired:
            conn.execute("DELETE FROM cal_events WHERE calendar_id=?", (calendar_id,))
        _store_events(conn, calendar_id, events)
        conn.execute("UPDATE cal_calendars SET sync_token=? WHERE id=?",
                     (sync_token, calendar_id))
        synced_at[calendar_id] = started
    resets = extra.get("token_resets", {})
    for calendar_id in expired:
        resets[calendar_id] = resets.get(calendar_id, 0) + 1
    live_set = set(live)
    extra.update(token_resets=resets, token_failures=failures,
                 tokenless=sorted(tokenless & live_set),
                 calendar_synced_at={k: v for k, v in synced_at.items() if k in live_set})
    store.set_state(conn, SERVICE, cursor="per-calendar", extra=extra)


# ---------------------------------------------------------------------------
# Reads
# ---------------------------------------------------------------------------

def parse_moment(text, end_of_day=False):
    """ISO date or datetime -> aware datetime (a date means local midnight)."""
    try:
        moment = datetime.fromisoformat(text.strip().replace("Z", "+00:00"))
    except ValueError:
        raise ValueError("Bad date '%s': use an ISO date or datetime" % text)
    if len(text.strip()) == 10 and end_of_day:
        moment = moment + timedelta(days=1)
    if moment.tzinfo is None:
        moment = moment.astimezone()
    return moment


def agenda(conn, start=None, end=None, calendars="selected", text=None):
    """Expanded events in [start, end) across the chosen calendars, sorted by start."""
    from lib.recurrence import expand
    from tools.calendar import shape_event

    if start:
        window_start = parse_moment(start)
    else:
        window_start = datetime.combine(datetime.now().date(), dtime()).astimezone()
    window_end = parse_moment(end, end_of_day=True) if end else window_start + timedelta(days=7)
    if window_end <= window_start:
        raise ValueError("--to must be after --from")

    rows = conn.execute("SELECT * FROM cal_calendars ORDER BY is_primary DESC, summary")
    chosen = []
    for row in rows:
        if calendars == "all" or (calendars == "selected" and row["selected"]) \
                or calendars == row["id"]:
            chosen.append(row)
    if calendars not in ("all", "selected") and not chosen:
        raise ValueError("Unknown calendar id: %s" % calendars)

    needle = text.lower() if text else None
    events = []
    for calendar in chosen:
        raw = [json.loads(r["raw"]) for r in conn.execute(
            "SELECT raw FROM cal_events WHERE calendar_id=?", (calendar["id"],))]
        for instance in expand(raw, calendar["time_zone"] or "UTC", window_start, window_end):
            shaped = shape_event(instance)
            if needle and needle not in " ".join(
                    (shaped["summary"], shaped["description"], shaped["location"])).lower():
                continue
            shaped["calendarId"] = calendar["id"]
            shaped["calendarSummary"] = calendar["summary"]
            events.append((_sort_key(instance), shaped))
    events.sort(key=lambda pair: pair[0])
    synced_at = store.get_state(conn, SERVICE)["extra"].get("calendar_synced_at", {})
    return {"events": [shaped for _, shaped in events],
            "window": {"from": window_start.isoformat(), "to": window_end.isoformat()},
            "calendars": [{"id": c["id"], "summary": c["summary"],
                           "synced_at": _iso(synced_at.get(c["id"])),
                           "slow": is_slow(c["id"], c["selected"])} for c in chosen]}


def _iso(stamp):
    if not stamp:
        return None
    return datetime.fromtimestamp(stamp, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _sort_key(event):
    start = event.get("start", {})
    if start.get("dateTime"):
        return datetime.fromisoformat(start["dateTime"].replace("Z", "+00:00")).timestamp()
    return datetime.fromisoformat(start["date"]).astimezone().timestamp()
