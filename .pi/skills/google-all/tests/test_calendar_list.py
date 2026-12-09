"""list_events output: the original keys stay, the meeting-prep keys are added."""
from unittest.mock import MagicMock

from tools.calendar import list_events


def _svc(items):
    svc = MagicMock()
    svc.events.return_value.list.return_value.execute.return_value = {"items": items}
    return svc


RECURRING = {
    "id": "abc_20261005T230000Z",
    "summary": "Board",
    "start": {"dateTime": "2026-10-05T19:00:00-04:00"},
    "end": {"dateTime": "2026-10-05T20:00:00-04:00"},
    "recurringEventId": "abc",
    "organizer": {"email": "professor@example.org", "self": True},
    "attendees": [
        {"email": "professor@example.org", "responseStatus": "accepted",
         "organizer": True, "self": True},
        {"email": "b@acme.com", "displayName": "Bob Acme",
         "responseStatus": "needsAction", "optional": True},
    ],
}


def test_original_keys_unchanged():
    ev = list_events(_svc([RECURRING]))["events"][0]
    for k in ("id", "summary", "start", "end", "location", "description",
              "htmlLink", "attendees"):
        assert k in ev
    a = ev["attendees"][1]
    assert a["email"] == "b@acme.com"
    assert a["responseStatus"] == "needsAction"
    assert a["organizer"] is False
    assert a["optional"] is True


def test_meeting_prep_keys_added():
    ev = list_events(_svc([RECURRING]))["events"][0]
    assert ev["recurringEventId"] == "abc"
    assert ev["organizer"] == "professor@example.org"
    me, bob = ev["attendees"]
    assert me["self"] is True and me["displayName"] == ""
    assert bob["self"] is False and bob["displayName"] == "Bob Acme"


def test_one_off_event_has_empty_series_and_organizer():
    ev = list_events(_svc([{"id": "x", "start": {"date": "2026-10-05"},
                            "end": {"date": "2026-10-06"}}]))["events"][0]
    assert ev["recurringEventId"] == ""
    assert ev["organizer"] == ""
    assert ev["attendees"] == []
