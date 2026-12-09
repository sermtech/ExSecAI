"""Offline tests for Calendar in the local store (spec 2026-10-26, part B: sync side)."""
import argparse
import json

import pytest

import google_cli
from lib import store, store_calendar

ACCOUNT = "me@example.com"


@pytest.fixture(autouse=True)
def store_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("GOOGLE_ALL_STORE_DIR", str(tmp_path))


def event(event_id, start="2026-10-27T10:00:00-07:00", end="2026-10-27T11:00:00-07:00",
          summary="Meeting", **extra):
    return dict({"id": event_id, "status": "confirmed", "summary": summary,
                 "start": {"dateTime": start}, "end": {"dateTime": end},
                 "updated": "2026-10-26T00:00:00Z"}, **extra)


class FakeCalendarApi:
    """Calendars with event logs; a sync token is the log length at issue time."""

    def __init__(self):
        self.calendars_list = [
            {"id": "primary@x", "summary": "Me", "primary": True, "selected": True,
             "timeZone": "America/Phoenix", "accessRole": "owner"},
            {"id": "holidays@x", "summary": "Holidays", "selected": False,
             "timeZone": "America/New_York", "accessRole": "reader"}]
        self.logs = {"primary@x": [], "holidays@x": []}
        self.expired = set()
        self.calls = []

    def put(self, calendar_id, item):
        self.logs[calendar_id].append(item)

    def changes(self, tokens, with_calendar_list=False):
        self.calls.append(dict(tokens))
        found = self._changes(tokens)
        return (list(self.calendars_list), found) if with_calendar_list else found

    def _changes(self, tokens):
        found = {}
        for calendar_id, token in tokens.items():
            log = self.logs[calendar_id]
            if token is not None and calendar_id in self.expired:
                self.expired.discard(calendar_id)
                found[calendar_id] = None
                continue
            start = int(token) if token else 0
            latest = {}
            for item in log[start:] if token else log:
                latest[item["id"]] = item
            items = list(latest.values())
            if token is None:
                items = [i for i in items if i.get("status") != "cancelled"
                         or i.get("recurringEventId")]
            found[calendar_id] = (items, str(len(log)))
        return found


CLOCK = [1_800_000_000.0]
LATER = store_calendar.SLOW_SYNC_SECONDS + 1


def tick(seconds=1):
    CLOCK[0] += seconds


def _sync(conn, api):
    store.freshen(conn, "calendar",
                  lambda c: store_calendar.incremental(c, api, now=lambda: CLOCK[0]), max_age=0)


def synced(api):
    conn = store.open_store(ACCOUNT, create=True)
    _sync(conn, api)
    return conn


def again(conn, api, advance=1):
    tick(advance)
    _sync(conn, api)


def stored(conn, calendar_id="primary@x"):
    return {row["id"]: row["status"] for row in conn.execute(
        "SELECT id, status FROM cal_events WHERE calendar_id=?", (calendar_id,))}


def test_first_sync_stores_calendars_events_and_tokens():
    api = FakeCalendarApi()
    api.put("primary@x", event("e1"))
    api.put("holidays@x", event("h1", summary="Holiday"))
    conn = synced(api)
    assert stored(conn) == {"e1": "confirmed"}
    rows = {r["id"]: dict(r) for r in conn.execute("SELECT * FROM cal_calendars")}
    assert rows["primary@x"]["sync_token"] == "1" and rows["primary@x"]["selected"] == 1
    assert rows["holidays@x"]["time_zone"] == "America/New_York"
    # One batch with the calendar list (nothing known yet), then every new calendar.
    assert api.calls == [{}, {"primary@x": None, "holidays@x": None}]


def test_incremental_uses_tokens_and_applies_changes_and_cancellations():
    api = FakeCalendarApi()
    api.put("primary@x", event("e1"))
    api.put("primary@x", event("e2"))
    conn = synced(api)
    api.put("primary@x", event("e1", summary="Moved"))
    api.put("primary@x", {"id": "e2", "status": "cancelled"})
    api.put("primary@x", event("e3"))
    again(conn, api)
    assert api.calls[-1] == {"primary@x": "2"}  # holidays@x is not selected: not due yet
    assert stored(conn) == {"e1": "confirmed", "e2": "cancelled", "e3": "confirmed"}
    summary = conn.execute("SELECT summary FROM cal_events WHERE id='e1'").fetchone()[0]
    assert summary == "Moved"


def test_expired_token_resyncs_only_that_calendar():
    api = FakeCalendarApi()
    api.put("primary@x", event("e1"))
    api.put("holidays@x", event("h1"))
    conn = synced(api)
    conn.execute("INSERT INTO cal_events(calendar_id, id, status, raw) "
                 "VALUES ('primary@x', 'ghost', 'confirmed', '{}')")
    api.expired.add("primary@x")
    again(conn, api)
    assert stored(conn) == {"e1": "confirmed"}
    assert stored(conn, "holidays@x") == {"h1": "confirmed"}
    assert api.calls[-1] == {"primary@x": None}
    assert store.get_state(conn, "calendar")["extra"]["token_resets"] == {"primary@x": 1}


def test_a_calendar_that_rejects_every_token_is_fetched_tokenless():
    api = FakeCalendarApi()
    api.put("holidays@x", event("h1"))
    conn = synced(api)
    for _ in range(2):
        api.expired.add("holidays@x")
        again(conn, api, advance=LATER)
    extra = store.get_state(conn, "calendar")["extra"]
    assert extra["tokenless"] == ["holidays@x"]
    calls_before = len(api.calls)
    again(conn, api, advance=LATER)
    assert len(api.calls) == calls_before + 1  # one batch, no 410 round trip
    assert api.calls[-1]["holidays@x"] is None
    assert stored(conn, "holidays@x") == {"h1": "confirmed"}


def test_one_expiry_does_not_make_a_calendar_tokenless():
    api = FakeCalendarApi()
    conn = synced(api)
    api.expired.add("primary@x")
    again(conn, api)
    again(conn, api)
    extra = store.get_state(conn, "calendar")["extra"]
    assert extra["tokenless"] == [] and extra["token_failures"] == {}


def test_removed_calendar_drops_its_events_and_new_calendar_syncs_in_full():
    api = FakeCalendarApi()
    api.put("holidays@x", event("h1"))
    conn = synced(api)
    api.calendars_list = [api.calendars_list[0], {
        "id": "new@x", "summary": "New", "selected": True, "timeZone": "UTC"}]
    api.logs["new@x"] = [event("n1")]
    again(conn, api)
    assert stored(conn, "holidays@x") == {}
    assert stored(conn, "new@x") == {"n1": "confirmed"}
    assert api.calls[-1]["new@x"] is None


def test_calendar_writes_mark_the_store_stale():
    api = FakeCalendarApi()
    conn = synced(api)
    args = argparse.Namespace(command="calendar-update", account=ACCOUNT)
    google_cli._invalidate_store(args)
    assert not store._is_fresh(conn, "calendar", 60)


def test_parse_moment_and_bad_input():
    assert store_calendar.parse_moment("2026-10-27").tzinfo is not None
    end = store_calendar.parse_moment("2026-10-27", end_of_day=True)
    assert end.day == 28
    with pytest.raises(ValueError, match="Bad date"):
        store_calendar.parse_moment("next tuesday")


# -- Agenda (reads expand locally) ---------------------------------------------------

def agenda_store():
    api = FakeCalendarApi()
    api.put("primary@x", event("once", start="2026-11-03T09:00:00-07:00",
                               end="2026-11-03T10:00:00-07:00", summary="Dentist"))
    api.put("primary@x", {
        "id": "weekly", "status": "confirmed", "summary": "Board meeting",
        "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=TU"],
        "start": {"dateTime": "2026-10-06T10:00:00-07:00", "timeZone": "America/Phoenix"},
        "end": {"dateTime": "2026-10-06T11:00:00-07:00", "timeZone": "America/Phoenix"}})
    api.put("primary@x", {"id": "weekly_20261110T170000Z", "status": "cancelled",
                          "recurringEventId": "weekly",
                          "originalStartTime": {"dateTime": "2026-11-10T10:00:00-07:00"}})
    api.put("holidays@x", {"id": "h1", "status": "confirmed", "summary": "Holiday",
                           "start": {"date": "2026-11-11"}, "end": {"date": "2026-11-12"}})
    return synced(api)


def test_agenda_expands_series_skips_cancelled_and_sorts():
    conn = agenda_store()
    result = store_calendar.agenda(conn, start="2026-11-01T00:00:00-07:00",
                                   end="2026-11-15T00:00:00-07:00", calendars="all")
    got = [(e["id"], e["start"]) for e in result["events"]]
    assert got == [("once", "2026-11-03T09:00:00-07:00"),
                   ("weekly_20261103T170000Z", "2026-11-03T10:00:00-07:00"),
                   ("h1", "2026-11-11")]  # 11-10 cancelled; holiday is midnight New York
    assert result["events"][1]["recurringEventId"] == "weekly"
    assert {e["calendarSummary"] for e in result["events"]} == {"Me", "Holidays"}


def test_agenda_defaults_to_selected_calendars_and_filters_text():
    conn = agenda_store()
    window = dict(start="2026-11-01T00:00:00-07:00", end="2026-11-15T00:00:00-07:00")
    selected = store_calendar.agenda(conn, **window)
    assert all(e["calendarId"] == "primary@x" for e in selected["events"])
    board = store_calendar.agenda(conn, text="board", **window)
    assert [e["id"] for e in board["events"]] == ["weekly_20261103T170000Z"]
    with pytest.raises(ValueError, match="Unknown calendar id"):
        store_calendar.agenda(conn, calendars="nope@x", **window)
    with pytest.raises(ValueError, match="after"):
        store_calendar.agenda(conn, start="2026-11-05", end="2026-11-01")


def test_unselected_and_holiday_calendars_sync_at_most_every_30_minutes():
    api = FakeCalendarApi()
    api.calendars_list.append({"id": "en.usa#holiday@group.v.calendar.google.com",
                               "summary": "US holidays", "selected": True,
                               "timeZone": "UTC", "accessRole": "reader"})
    api.logs["en.usa#holiday@group.v.calendar.google.com"] = []
    conn = synced(api)
    api.put("holidays@x", event("h2"))
    again(conn, api)
    assert set(api.calls[-1]) == {"primary@x"}
    assert "h2" not in stored(conn, "holidays@x")
    again(conn, api, advance=LATER)
    assert set(api.calls[-1]) == {"primary@x", "holidays@x",
                                  "en.usa#holiday@group.v.calendar.google.com"}
    assert "h2" in stored(conn, "holidays@x")


def test_agenda_reports_each_calendars_freshness():
    api = FakeCalendarApi()
    conn = synced(api)
    again(conn, api)
    result = store_calendar.agenda(conn, start="2026-11-01", end="2026-11-02", calendars="all")
    by_id = {c["id"]: c for c in result["calendars"]}
    assert by_id["primary@x"]["slow"] is False and by_id["holidays@x"]["slow"] is True
    assert by_id["primary@x"]["synced_at"] > by_id["holidays@x"]["synced_at"]
