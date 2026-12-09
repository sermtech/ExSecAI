"""
Google Calendar tool functions for the google-all skill.

Plain synchronous wrappers around the Google Calendar API (googleapiclient).
Each function takes a Calendar API service object as the first parameter.
"""

import datetime
import logging

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------

def _correct_time_format(time_str, param_name):
    """
    Ensure a time string is RFC3339-compliant for the Calendar API.
    Accepts ISO 8601 strings; appends 'Z' for UTC when no timezone info
    is present, and converts date-only strings to midnight UTC.

    Args:
        time_str: The time string to normalise (may be None).
        param_name: Name of the parameter (for logging).

    Returns:
        Normalised time string, or None if input is None.
    """
    if not time_str:
        return None

    # Date-only format (YYYY-MM-DD)
    if len(time_str) == 10 and time_str.count("-") == 2:
        datetime.datetime.strptime(time_str, "%Y-%m-%d")  # validate
        formatted = "%sT00:00:00Z" % time_str
        logger.info(
            "Formatting date-only %s '%s' to RFC3339: '%s'",
            param_name, time_str, formatted,
        )
        return formatted

    # YYYY-MM-DDTHH:MM:SS without timezone -- append Z
    if (
        len(time_str) == 19
        and time_str[10] == "T"
        and time_str.count(":") == 2
        and not (
            time_str.endswith("Z")
            or ("+" in time_str[10:])
            or ("-" in time_str[10:])
        )
    ):
        datetime.datetime.strptime(time_str, "%Y-%m-%dT%H:%M:%S")  # validate
        logger.info(
            "Formatting %s '%s' by appending 'Z' for UTC.", param_name, time_str
        )
        return time_str + "Z"

    # Already has timezone info or does not match our patterns
    return time_str


# ---------------------------------------------------------------------------
# Public tool functions
# ---------------------------------------------------------------------------

def list_events(
    service,
    time_min=None,
    time_max=None,
    max_results=10,
    calendar_id="primary",
    query=None,
):
    """
    List events from a Google Calendar within a time range.

    Args:
        service: Google Calendar API service object.
        time_min: Start of the time range (ISO 8601 string, optional).
                  Defaults to current UTC time when not provided.
        time_max: End of the time range (ISO 8601 string, optional).
        max_results: Maximum number of events to return (default 10).
        calendar_id: Calendar ID (default 'primary').
        query: Free-text search term for events (optional).

    Returns:
        dict with 'events' list. Each event contains id, summary,
        start, end, location, description, htmlLink, attendees
        (email, responseStatus, organizer, optional, displayName, self),
        recurringEventId ('' for a one-off) and organizer (email or '').
    """
    formatted_min = _correct_time_format(time_min, "time_min")
    if not formatted_min:
        utc_now = datetime.datetime.now(datetime.timezone.utc)
        formatted_min = utc_now.isoformat().replace("+00:00", "Z")

    formatted_max = _correct_time_format(time_max, "time_max")

    request_params = {
        "calendarId": calendar_id,
        "timeMin": formatted_min,
        "maxResults": max_results,
        "singleEvents": True,
        "orderBy": "startTime",
    }

    if formatted_max:
        request_params["timeMax"] = formatted_max

    if query:
        request_params["q"] = query

    events_result = service.events().list(**request_params).execute()
    items = events_result.get("items", [])

    return {"events": [shape_event(item) for item in items]}


def shape_event(item):
    """The calendar-list fields of one event resource."""
    start = item.get("start", {})
    end = item.get("end", {})
    attendee_list = [
        {
            "email": a.get("email", ""),
            "responseStatus": a.get("responseStatus", ""),
            "organizer": a.get("organizer", False),
            "optional": a.get("optional", False),
            "displayName": a.get("displayName", ""),
            "self": a.get("self", False),
        }
        for a in item.get("attendees", [])
    ]
    return {
        "id": item.get("id"),
        "summary": item.get("summary", ""),
        "start": start.get("dateTime", start.get("date", "")),
        "end": end.get("dateTime", end.get("date", "")),
        "location": item.get("location", ""),
        "description": item.get("description", ""),
        "htmlLink": item.get("htmlLink", ""),
        "attendees": attendee_list,
        "recurringEventId": item.get("recurringEventId", ""),
        "organizer": (item.get("organizer") or {}).get("email", ""),
    }



def create_event(
    service,
    summary,
    start,
    end,
    description=None,
    location=None,
    calendar_id="primary",
    attendees=None,
    timezone=None,
):
    """
    Create a new calendar event.

    Args:
        service: Google Calendar API service object.
        summary: Event title.
        start: Start time (ISO 8601 string, e.g. '2024-05-12T10:00:00Z'
               or '2024-05-12' for all-day).
        end: End time (ISO 8601 string).
        description: Event description (optional).
        location: Event location (optional).
        calendar_id: Calendar ID (default 'primary').
        attendees: List of attendee email addresses (optional).
        timezone: Timezone string, e.g. 'America/New_York' (optional).

    Returns:
        dict with id, summary, htmlLink, start, end.
    """
    event_body = {
        "summary": summary,
        "start": (
            {"date": start} if "T" not in start else {"dateTime": start}
        ),
        "end": (
            {"date": end} if "T" not in end else {"dateTime": end}
        ),
    }

    if description:
        event_body["description"] = description
    if location:
        event_body["location"] = location
    if timezone:
        if "dateTime" in event_body["start"]:
            event_body["start"]["timeZone"] = timezone
        if "dateTime" in event_body["end"]:
            event_body["end"]["timeZone"] = timezone
    if attendees:
        event_body["attendees"] = [{"email": email} for email in attendees]

    created_event = (
        service.events()
        .insert(calendarId=calendar_id, body=event_body)
        .execute()
    )

    created_start = created_event.get("start", {})
    created_end = created_event.get("end", {})

    return {
        "id": created_event.get("id"),
        "summary": created_event.get("summary", summary),
        "htmlLink": created_event.get("htmlLink", ""),
        "start": created_start.get("dateTime", created_start.get("date", "")),
        "end": created_end.get("dateTime", created_end.get("date", "")),
    }


def list_calendars(service):
    """
    List all calendars accessible to the authenticated user.

    Args:
        service: Google Calendar API service object.

    Returns:
        dict with 'calendars' list. Each entry has id, summary, primary.
    """
    calendar_list_response = service.calendarList().list().execute()
    items = calendar_list_response.get("items", [])

    calendars = []
    for cal in items:
        calendars.append({
            "id": cal.get("id"),
            "summary": cal.get("summary", ""),
            "primary": cal.get("primary", False),
        })

    return {"calendars": calendars}


def create_calendar(service, summary, description=None, timezone="America/New_York"):
    """
    Create a new secondary calendar in the user's calendar list.

    Args:
        service: Google Calendar API service object.
        summary: Calendar name.
        description: Calendar description (optional).
        timezone: IANA timezone string (default 'America/New_York').

    Returns:
        dict with id, summary, description, timeZone, htmlLink.
    """
    calendar_body = {
        "summary": summary,
        "timeZone": timezone,
    }
    if description:
        calendar_body["description"] = description

    created_calendar = (
        service.calendars()
        .insert(body=calendar_body)
        .execute()
    )

    return {
        "id": created_calendar.get("id"),
        "summary": created_calendar.get("summary", summary),
        "description": created_calendar.get("description", ""),
        "timeZone": created_calendar.get("timeZone", timezone),
        "htmlLink": created_calendar.get("htmlLink", ""),
    }


def get_event(service, event_id, calendar_id="primary"):
    """
    Get a single calendar event by ID.

    Args:
        service: Google Calendar API service object.
        event_id: The unique event ID.
        calendar_id: Calendar ID (default 'primary').

    Returns:
        dict with id, summary, start, end, description, location,
        htmlLink, attendees.
    """
    event = (
        service.events()
        .get(calendarId=calendar_id, eventId=event_id)
        .execute()
    )

    start = event.get("start", {})
    end = event.get("end", {})
    attendees_raw = event.get("attendees", [])
    attendee_list = [
        {
            "email": a.get("email", ""),
            "responseStatus": a.get("responseStatus", ""),
            "organizer": a.get("organizer", False),
            "optional": a.get("optional", False),
        }
        for a in attendees_raw
    ]

    return {
        "id": event.get("id"),
        "summary": event.get("summary", ""),
        "start": start.get("dateTime", start.get("date", "")),
        "end": end.get("dateTime", end.get("date", "")),
        "description": event.get("description", ""),
        "location": event.get("location", ""),
        "htmlLink": event.get("htmlLink", ""),
        "attendees": attendee_list,
    }


def update_event(
    service,
    event_id,
    calendar_id="primary",
    summary=None,
    start=None,
    end=None,
    description=None,
    location=None,
    attendees=None,
    timezone=None,
):
    """
    Update an existing calendar event (partial patch).

    Args:
        service: Google Calendar API service object.
        event_id: The unique event ID.
        calendar_id: Calendar ID (default 'primary').
        summary: New event title (optional).
        start: New start time, ISO 8601 (optional).
        end: New end time, ISO 8601 (optional).
        description: New description (optional).
        location: New location (optional).
        attendees: Comma-separated attendee emails or list (optional).
        timezone: Timezone string, e.g. 'America/New_York' (optional).

    Returns:
        dict with id, summary, htmlLink, start, end.
    """
    patch_body = {}

    if summary is not None:
        patch_body["summary"] = summary
    if description is not None:
        patch_body["description"] = description
    if location is not None:
        patch_body["location"] = location
    if start is not None:
        if "T" not in start:
            patch_body["start"] = {"date": start}
        else:
            patch_body["start"] = {"dateTime": start}
            if timezone:
                patch_body["start"]["timeZone"] = timezone
    if end is not None:
        if "T" not in end:
            patch_body["end"] = {"date": end}
        else:
            patch_body["end"] = {"dateTime": end}
            if timezone:
                patch_body["end"]["timeZone"] = timezone
    if attendees is not None:
        if isinstance(attendees, str):
            attendees = [e.strip() for e in attendees.split(",")]
        patch_body["attendees"] = [{"email": email} for email in attendees]

    if not patch_body:
        raise ValueError("No fields provided for update")

    updated_event = (
        service.events()
        .patch(calendarId=calendar_id, eventId=event_id, body=patch_body)
        .execute()
    )

    updated_start = updated_event.get("start", {})
    updated_end = updated_event.get("end", {})

    return {
        "id": updated_event.get("id"),
        "summary": updated_event.get("summary", ""),
        "htmlLink": updated_event.get("htmlLink", ""),
        "start": updated_start.get("dateTime", updated_start.get("date", "")),
        "end": updated_end.get("dateTime", updated_end.get("date", "")),
    }


def delete_event(service, event_id, calendar_id="primary"):
    """
    Delete a calendar event.

    Args:
        service: Google Calendar API service object.
        event_id: The unique event ID.
        calendar_id: Calendar ID (default 'primary').

    Returns:
        dict with 'deleted' (bool) and 'eventId'.
    """
    # Verify the event exists first (fail fast)
    service.events().get(
        calendarId=calendar_id, eventId=event_id
    ).execute()

    service.events().delete(
        calendarId=calendar_id, eventId=event_id
    ).execute()

    return {
        "deleted": True,
        "eventId": event_id,
    }
