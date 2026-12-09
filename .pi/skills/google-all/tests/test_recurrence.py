"""Offline tests for lib.recurrence.expand.

Expected ids and times are written out by hand from Google's formats
(measured with tests/live_calendar_golden.py), not computed by the code.
"""

from datetime import datetime, timezone

import pytest

from lib.recurrence import expand

UTC = timezone.utc


def W(a, b):
    """Window from two ISO strings (UTC)."""
    return datetime.fromisoformat(a).replace(tzinfo=UTC), datetime.fromisoformat(b).replace(tzinfo=UTC)


def series(id, start, end, rules, tz="America/Phoenix", **kw):
    ev = {"id": id, "status": "confirmed", "summary": "S", "recurrence": rules}
    if "T" in start:
        ev["start"] = {"dateTime": start, "timeZone": tz}
        ev["end"] = {"dateTime": end, "timeZone": tz}
    else:
        ev["start"], ev["end"] = {"date": start}, {"date": end}
    ev.update(kw)
    return ev


def ids(result):
    return [e["id"] for e in result]


def utc(v):
    return datetime.fromisoformat(v["dateTime"]).astimezone(UTC).strftime("%Y-%m-%dT%H:%M")


# ---------------------------------------------------------------- basic rules

def test_daily_count():
    s = series("d1", "2026-03-02T09:00:00-07:00", "2026-03-02T10:00:00-07:00", ["RRULE:FREQ=DAILY;COUNT=3"])
    out = expand([s], "America/Phoenix", *W("2026-03-01", "2026-04-01"))
    assert ids(out) == ["d1_20260302T160000Z", "d1_20260303T160000Z", "d1_20260304T160000Z"]
    first = out[0]
    assert first["recurringEventId"] == "d1"
    assert first["start"] == {"dateTime": "2026-03-02T09:00:00-07:00", "timeZone": "America/Phoenix"}
    assert first["end"] == {"dateTime": "2026-03-02T10:00:00-07:00", "timeZone": "America/Phoenix"}
    assert first["originalStartTime"] == first["start"]
    assert first["summary"] == "S" and first["status"] == "confirmed" and "recurrence" not in first


def test_weekly_until_utc_is_inclusive_with_local_dtstart():
    # Tue/Thu 18:00 New York; UNTIL is exactly the Thu 2026-03-12 instance (22:00Z, EDT).
    s = series("w1", "2026-03-03T18:00:00-05:00", "2026-03-03T19:00:00-05:00",
               ["RRULE:FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20260312T220000Z"], tz="America/New_York")
    out = expand([s], "America/New_York", *W("2026-03-01", "2026-04-01"))
    assert ids(out) == ["w1_20260303T230000Z", "w1_20260305T230000Z",
                        "w1_20260310T220000Z", "w1_20260312T220000Z"]


def test_monthly_nth_weekday_and_interval():
    s = series("m1", "2026-01-02T19:00:00-07:00", "2026-01-02T20:00:00-07:00",
               ["RRULE:FREQ=MONTHLY;INTERVAL=2;BYDAY=1FR"])
    out = expand([s], "America/Phoenix", *W("2026-01-01", "2026-08-01"))
    # first Fridays of Jan, Mar, May, Jul 2026
    assert ids(out) == ["m1_20260103T020000Z", "m1_20260307T020000Z", "m1_20260502T020000Z", "m1_20260704T020000Z"]


def test_yearly_bymonthday_without_bymonth_stays_in_start_month():
    # Google (measured) repeats only in the start month; RFC 5545 would give every month.
    s = series("y1", "2008-09-12", "2008-09-13", ["RRULE:FREQ=YEARLY;BYMONTHDAY=12"])
    out = expand([s], "America/New_York", *W("2026-01-01", "2028-01-01"))
    assert ids(out) == ["y1_20260912", "y1_20270912"]


def test_exdate_with_tzid_and_rdate():
    s = series("x1", "2026-03-02T09:00:00-07:00", "2026-03-02T10:00:00-07:00",
               ["RRULE:FREQ=DAILY;COUNT=3", "EXDATE;TZID=America/Phoenix:20260303T090000",
                "RDATE;TZID=America/Phoenix:20260310T090000"])
    out = expand([s], "America/Phoenix", *W("2026-03-01", "2026-04-01"))
    assert ids(out) == ["x1_20260302T160000Z", "x1_20260304T160000Z", "x1_20260310T160000Z"]


# ------------------------------------------------------------------ exceptions

def _weekly_tue():
    return series("t1", "2026-03-03T10:00:00-07:00", "2026-03-03T11:00:00-07:00", ["RRULE:FREQ=WEEKLY;BYDAY=TU"])


def test_moved_instance_inside_window_scenario():
    # Spec scenario: weekly Tuesday 10:00 Phoenix; next Tuesday moved to Wednesday 14:00.
    moved = {"id": "t1_20260310T170000Z", "status": "confirmed", "recurringEventId": "t1",
             "originalStartTime": {"dateTime": "2026-03-10T10:00:00-07:00", "timeZone": "America/Phoenix"},
             "start": {"dateTime": "2026-03-11T14:00:00-07:00", "timeZone": "America/Phoenix"},
             "end": {"dateTime": "2026-03-11T15:00:00-07:00", "timeZone": "America/Phoenix"}}
    out = expand([_weekly_tue(), moved], "America/Phoenix", *W("2026-03-09", "2026-03-16"))
    assert len(out) == 1 and out[0] is moved
    assert utc(out[0]["start"]) == "2026-03-11T21:00"


def test_moved_instance_out_of_window_hides_original():
    moved = {"id": "t1_20260310T170000Z", "status": "confirmed", "recurringEventId": "t1",
             "originalStartTime": {"dateTime": "2026-03-10T17:00:00Z"},
             "start": {"dateTime": "2026-03-20T10:00:00-07:00"}, "end": {"dateTime": "2026-03-20T11:00:00-07:00"}}
    out = expand([_weekly_tue(), moved], "America/Phoenix", *W("2026-03-09", "2026-03-16"))
    assert out == []


def test_moved_instance_into_window_from_outside():
    moved = {"id": "t1_20260324T170000Z", "status": "confirmed", "recurringEventId": "t1",
             "originalStartTime": {"dateTime": "2026-03-24T10:00:00-07:00"},
             "start": {"dateTime": "2026-03-12T08:00:00-07:00"}, "end": {"dateTime": "2026-03-12T09:00:00-07:00"}}
    out = expand([_weekly_tue(), moved], "America/Phoenix", *W("2026-03-09", "2026-03-16"))
    assert ids(out) == ["t1_20260310T170000Z", "t1_20260324T170000Z"]


def test_cancelled_instance_with_minimal_fields_is_removed():
    gone = {"id": "t1_20260310T170000Z", "status": "cancelled", "recurringEventId": "t1",
            "originalStartTime": {"dateTime": "2026-03-10T10:00:00-07:00"}}
    out = expand([_weekly_tue(), gone], "America/Phoenix", *W("2026-03-01", "2026-03-20"))
    assert ids(out) == ["t1_20260303T170000Z", "t1_20260317T170000Z"]


def test_cancelled_series_hides_instances_and_exceptions():
    s = _weekly_tue()
    s["status"] = "cancelled"
    moved = {"id": "t1_20260310T170000Z", "status": "confirmed", "recurringEventId": "t1",
             "originalStartTime": {"dateTime": "2026-03-10T10:00:00-07:00"},
             "start": {"dateTime": "2026-03-11T14:00:00-07:00"}, "end": {"dateTime": "2026-03-11T15:00:00-07:00"}}
    assert expand([s, moved], "America/Phoenix", *W("2026-03-01", "2026-03-20")) == []


def test_split_series_instances_use_base_id():
    # "This and following" edit: Google names the new series <base>_R<UTC start>.
    old = series("abc", "2026-03-03T10:00:00-07:00", "2026-03-03T11:00:00-07:00",
                 ["RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20260310T065959Z"])
    new = series("abc_R20260310T180000", "2026-03-10T11:00:00-07:00", "2026-03-10T12:00:00-07:00",
                 ["RRULE:FREQ=WEEKLY;BYDAY=TU"])
    out = expand([old, new], "America/Phoenix", *W("2026-03-01", "2026-03-20"))
    assert ids(out) == ["abc_20260303T170000Z", "abc_20260310T180000Z", "abc_20260317T180000Z"]
    assert [e["recurringEventId"] for e in out] == ["abc", "abc_R20260310T180000", "abc_R20260310T180000"]


def test_730_instance_cap_counts_whole_split_chain():
    # Daily from 2024-01-01: instance 730 is 2025-12-30; nothing after it exists in Google.
    s = series("cap", "2024-01-01T09:00:00-07:00", "2024-01-01T09:30:00-07:00", ["RRULE:FREQ=DAILY"])
    out = expand([s], "America/Phoenix", *W("2025-12-28", "2026-01-05"))
    assert ids(out) == ["cap_20251228T160000Z", "cap_20251229T160000Z", "cap_20251230T160000Z"]
    # Same total split into two series: the continuation inherits the count.
    a = series("cap", "2024-01-01T09:00:00-07:00", "2024-01-01T09:30:00-07:00",
               ["RRULE:FREQ=DAILY;UNTIL=20250101T065959Z"])
    b = series("cap_R20250101T160000", "2025-01-01T09:00:00-07:00", "2025-01-01T09:30:00-07:00", ["RRULE:FREQ=DAILY"])
    assert ids(expand([a, b], "America/Phoenix", *W("2025-12-28", "2026-01-05"))) == ids(out)


# ------------------------------------------------------------- all-day + zones

def test_all_day_series_ids_dates_and_exdate():
    s = series("ad", "2026-03-02", "2026-03-03", ["RRULE:FREQ=WEEKLY;UNTIL=20260323", "EXDATE;VALUE=DATE:20260309"])
    out = expand([s], "America/Phoenix", *W("2026-03-01", "2026-04-01"))
    assert ids(out) == ["ad_20260302", "ad_20260316", "ad_20260323"]
    assert out[0]["start"] == {"date": "2026-03-02"} and out[0]["end"] == {"date": "2026-03-03"}
    assert out[0]["originalStartTime"] == {"date": "2026-03-02"}


def test_all_day_window_uses_calendar_midnight():
    s = series("ad", "2026-03-02", "2026-03-03", ["RRULE:FREQ=DAILY;COUNT=3"])
    # Phoenix midnight of 03-03 is 07:00Z. Window [03-03 06:00Z, 03-04 07:00Z):
    # 03-02 ends 03-03 07:00Z > start -> in; 03-04 starts 03-04 07:00Z == end -> out.
    out = expand([s], "America/Phoenix", *W("2026-03-03T06:00", "2026-03-04T07:00"))
    assert ids(out) == ["ad_20260302", "ad_20260303"]


@pytest.mark.parametrize("tz,first_utc,after_dst_utc", [
    ("America/New_York", "20261027T140000Z", "20261103T150000Z"),  # DST ends 2026-11-01
    ("America/Phoenix", "20261027T170000Z", "20261103T170000Z"),   # no DST
])
def test_dst_keeps_wall_clock(tz, first_utc, after_dst_utc):
    off = "-04:00" if tz == "America/New_York" else "-07:00"
    s = series("dst", f"2026-10-20T10:00:00{off}", f"2026-10-20T11:00:00{off}", ["RRULE:FREQ=WEEKLY"], tz=tz)
    out = expand([s], tz, *W("2026-10-26", "2026-11-05"))
    assert ids(out) == [f"dst_{first_utc}", f"dst_{after_dst_utc}"]
    for e in out:
        assert e["start"]["dateTime"][11:16] == "10:00"  # same local time on both sides


def test_series_zone_differs_from_calendar_zone():
    s = series("tz", "2026-11-02T05:00:00-05:00", "2026-11-02T06:00:00-05:00", ["RRULE:FREQ=DAILY;COUNT=1"],
               tz="America/New_York")
    out = expand([s], "America/Phoenix", *W("2026-11-01", "2026-11-03"))
    assert ids(out) == ["tz_20261102T100000Z"]
    # rendered in the calendar's offset, tagged with the series zone (as Google does)
    assert out[0]["start"] == {"dateTime": "2026-11-02T03:00:00-07:00", "timeZone": "America/New_York"}


def test_series_without_timezone_uses_calendar_zone():
    s = series("nz", "2026-10-27T10:00:00-04:00", "2026-10-27T11:00:00-04:00", ["RRULE:FREQ=WEEKLY;COUNT=2"])
    del s["start"]["timeZone"], s["end"]["timeZone"]
    out = expand([s], "America/New_York", *W("2026-10-26", "2026-11-05"))
    assert ids(out) == ["nz_20261027T140000Z", "nz_20261103T150000Z"]


# ------------------------------------------------------------ window + one-offs

def test_window_overlap_boundaries():
    def one(id, a, b):
        return {"id": id, "status": "confirmed", "start": {"dateTime": a}, "end": {"dateTime": b}}
    evs = [one("ends_at_start", "2026-03-01T09:00:00Z", "2026-03-01T10:00:00Z"),
           one("spans_start", "2026-03-01T09:30:00Z", "2026-03-01T10:30:00Z"),
           one("starts_at_end", "2026-03-01T12:00:00Z", "2026-03-01T13:00:00Z"),
           one("spans_end", "2026-03-01T11:30:00Z", "2026-03-01T12:30:00Z"),
           {**one("cancelled", "2026-03-01T11:00:00Z", "2026-03-01T11:10:00Z"), "status": "cancelled"},
           {**one("tentative", "2026-03-01T11:00:00Z", "2026-03-01T11:10:00Z"), "status": "tentative"}]
    out = expand(evs, "UTC", *W("2026-03-01T10:00", "2026-03-01T12:00"))
    assert ids(out) == ["spans_start", "tentative", "spans_end"]


def test_recurring_instance_spanning_window_start_is_included():
    s = series("sp", "2026-03-01T23:00:00-07:00", "2026-03-02T01:00:00-07:00", ["RRULE:FREQ=DAILY;COUNT=2"])
    out = expand([s], "America/Phoenix", *W("2026-03-02T07:30", "2026-03-02T08:00"))
    assert ids(out) == ["sp_20260302T060000Z"]


def test_bad_rrule_raises_naming_event():
    s = series("bad1", "2026-03-02T09:00:00-07:00", "2026-03-02T10:00:00-07:00", ["RRULE:FREQ=SOMETIMES"])
    with pytest.raises(ValueError, match="bad1"):
        expand([s], "America/Phoenix", *W("2026-03-01", "2026-04-01"))


def test_unknown_recurrence_property_raises():
    s = series("bad2", "2026-03-02T09:00:00-07:00", "2026-03-02T10:00:00-07:00", ["EXRULE:FREQ=DAILY"])
    with pytest.raises(ValueError, match="bad2"):
        expand([s], "America/Phoenix", *W("2026-03-01", "2026-04-01"))


def test_naive_window_rejected():
    with pytest.raises(ValueError):
        expand([], "UTC", datetime(2026, 1, 1), datetime(2026, 2, 1))


def test_results_sorted_by_start():
    s = _weekly_tue()
    one = {"id": "o", "status": "confirmed", "start": {"dateTime": "2026-03-04T00:00:00-07:00"},
           "end": {"dateTime": "2026-03-04T01:00:00-07:00"}}
    out = expand([one, s], "America/Phoenix", *W("2026-03-01", "2026-03-12"))
    assert ids(out) == ["t1_20260303T170000Z", "o", "t1_20260310T170000Z"]


def test_far_future_window_is_bounded_by_the_cap():
    # Weekly from 2026 reaches 730 instances in 2039, so 2099 is empty and the
    # iteration stops at the cap instead of walking 73 years per series.
    import time
    evs = [series(f"f{i}", "2026-01-01T09:00:00-07:00", "2026-01-01T10:00:00-07:00", ["RRULE:FREQ=WEEKLY"])
           for i in range(50)]
    t0 = time.perf_counter()
    assert expand(evs, "America/Phoenix", *W("2099-01-01", "2099-04-01")) == []
    assert time.perf_counter() - t0 < 5
