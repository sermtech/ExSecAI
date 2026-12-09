"""
Google Workspace OAuth Scopes - simplified for CLI use.

Scope URL constants organized by service name.
"""

# Base scopes (always required for user identification)
BASE_SCOPES = [
    "https://www.googleapis.com/auth/userinfo.email",
    "https://www.googleapis.com/auth/userinfo.profile",
    "openid",
]

# Service-to-scopes mapping
SERVICE_SCOPES = {
    "gmail": [
        "https://www.googleapis.com/auth/gmail.readonly",
        "https://www.googleapis.com/auth/gmail.send",
        "https://www.googleapis.com/auth/gmail.compose",
        "https://www.googleapis.com/auth/gmail.modify",
        "https://www.googleapis.com/auth/gmail.labels",
        "https://www.googleapis.com/auth/gmail.settings.basic",
    ],
    "calendar": [
        "https://www.googleapis.com/auth/calendar",
        "https://www.googleapis.com/auth/calendar.readonly",
        "https://www.googleapis.com/auth/calendar.events",
    ],
    "drive": [
        "https://www.googleapis.com/auth/drive",
        "https://www.googleapis.com/auth/drive.readonly",
        "https://www.googleapis.com/auth/drive.file",
    ],
    "docs": [
        "https://www.googleapis.com/auth/documents.readonly",
        "https://www.googleapis.com/auth/documents",
    ],
    "sheets": [
        "https://www.googleapis.com/auth/spreadsheets.readonly",
        "https://www.googleapis.com/auth/spreadsheets",
    ],
    "slides": [
        "https://www.googleapis.com/auth/presentations",
        "https://www.googleapis.com/auth/presentations.readonly",
    ],
    "forms": [
        "https://www.googleapis.com/auth/forms.body",
        "https://www.googleapis.com/auth/forms.body.readonly",
        "https://www.googleapis.com/auth/forms.responses.readonly",
    ],
    "tasks": [
        "https://www.googleapis.com/auth/tasks",
        "https://www.googleapis.com/auth/tasks.readonly",
    ],
    "youtube": [
        "https://www.googleapis.com/auth/youtube.force-ssl",
        "https://www.googleapis.com/auth/youtube.readonly",
    ],
    "chat": [
        "https://www.googleapis.com/auth/chat.messages.readonly",
        "https://www.googleapis.com/auth/chat.messages",
        "https://www.googleapis.com/auth/chat.spaces",
    ],
    "appscript": [
        "https://www.googleapis.com/auth/script.projects",
        "https://www.googleapis.com/auth/script.projects.readonly",
        "https://www.googleapis.com/auth/script.deployments",
        "https://www.googleapis.com/auth/script.deployments.readonly",
        "https://www.googleapis.com/auth/script.processes",
        "https://www.googleapis.com/auth/script.metrics",
        "https://www.googleapis.com/auth/drive.file",
    ],
    "search": [
        "https://www.googleapis.com/auth/cse",
    ],
}


def get_all_scopes():
    """Return a deduplicated list of all scopes (base + all services)."""
    scopes = list(BASE_SCOPES)
    for service_scopes in SERVICE_SCOPES.values():
        scopes.extend(service_scopes)
    return list(set(scopes))


def get_scopes_for_services(service_names):
    """Return deduplicated scopes for the given service names plus base scopes.

    Args:
        service_names: list of service name strings (e.g. ["gmail", "drive"])

    Returns:
        list of scope URL strings
    """
    scopes = list(BASE_SCOPES)
    for name in service_names:
        if name in SERVICE_SCOPES:
            scopes.extend(SERVICE_SCOPES[name])
    return list(set(scopes))
