"""
Google Tasks tool functions for the google-all skill.

Plain synchronous functions. Each takes a Tasks API service object as first parameter.
No async, no decorators, no fallbacks. Fail fast on errors.
"""

import logging

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Tool functions
# ---------------------------------------------------------------------------

def list_tasklists(service):
    """
    List all task lists for the authenticated user.

    Args:
        service: Google Tasks API service object.

    Returns:
        dict with keys: 'tasklists' (list of tasklist dicts), 'count' (int).
    """
    result = service.tasklists().list(maxResults=100).execute()
    items = result.get("items", [])

    tasklists = []
    for tl in items:
        tasklists.append({
            "id": tl["id"],
            "title": tl.get("title", "Untitled"),
            "updated": tl.get("updated"),
            "selfLink": tl.get("selfLink"),
        })

    return {
        "tasklists": tasklists,
        "count": len(tasklists),
    }


def list_tasks(service, tasklist_id="@default", max_results=100, show_completed=True, show_hidden=False):
    """
    List tasks in a specific task list.

    Args:
        service: Google Tasks API service object.
        tasklist_id: The task list ID. Defaults to "@default".
        max_results: Maximum number of tasks to return. Defaults to 100.
        show_completed: Whether to include completed tasks. Defaults to True.
        show_hidden: Whether to include hidden tasks. Defaults to False.

    Returns:
        dict with keys: 'tasks' (list of task dicts), 'count' (int), 'tasklist_id' (str).
    """
    params = {
        "tasklist": tasklist_id,
        "maxResults": max_results,
        "showCompleted": show_completed,
        "showDeleted": False,
        "showHidden": show_hidden,
    }

    all_tasks = []
    next_page_token = None

    while True:
        if next_page_token:
            params["pageToken"] = next_page_token

        result = service.tasks().list(**params).execute()
        items = result.get("items", [])
        all_tasks.extend(items)

        next_page_token = result.get("nextPageToken")
        if not next_page_token or len(all_tasks) >= max_results:
            break

    tasks = []
    for task in all_tasks:
        tasks.append({
            "id": task["id"],
            "title": task.get("title", ""),
            "status": task.get("status"),
            "due": task.get("due"),
            "notes": task.get("notes"),
            "updated": task.get("updated"),
            "completed": task.get("completed"),
            "parent": task.get("parent"),
            "position": task.get("position"),
        })

    return {
        "tasks": tasks,
        "count": len(tasks),
        "tasklist_id": tasklist_id,
    }


def create_task(service, title, notes=None, due=None, tasklist_id="@default", parent=None):
    """
    Create a new task in a task list.

    Args:
        service: Google Tasks API service object.
        title: Title of the task.
        notes: Optional notes/description for the task.
        due: Optional due date in RFC 3339 format (e.g., "2026-03-01T00:00:00Z").
        tasklist_id: The task list ID. Defaults to "@default".
        parent: Optional parent task ID (for creating subtasks).

    Returns:
        dict with keys: 'id', 'title', 'status', 'due', 'notes', 'updated',
        'tasklist_id', 'webViewLink'.
    """
    body = {"title": title}
    if notes:
        body["notes"] = notes
    if due:
        body["due"] = due

    params = {"tasklist": tasklist_id, "body": body}
    if parent:
        params["parent"] = parent

    result = service.tasks().insert(**params).execute()

    return {
        "id": result["id"],
        "title": result.get("title", title),
        "status": result.get("status"),
        "due": result.get("due"),
        "notes": result.get("notes"),
        "updated": result.get("updated"),
        "tasklist_id": tasklist_id,
        "webViewLink": result.get("webViewLink"),
    }


def complete_task(service, task_id, tasklist_id="@default"):
    """
    Mark a task as completed.

    Args:
        service: Google Tasks API service object.
        task_id: The task ID to complete.
        tasklist_id: The task list ID containing the task. Defaults to "@default".

    Returns:
        dict with keys: 'id', 'title', 'status', 'completed', 'updated', 'tasklist_id'.
    """
    # Get current task to preserve fields
    current = service.tasks().get(tasklist=tasklist_id, task=task_id).execute()

    body = {
        "id": task_id,
        "title": current.get("title", ""),
        "status": "completed",
    }
    # Preserve notes and due if present
    if current.get("notes"):
        body["notes"] = current["notes"]
    if current.get("due"):
        body["due"] = current["due"]

    result = (
        service.tasks()
        .update(tasklist=tasklist_id, task=task_id, body=body)
        .execute()
    )

    return {
        "id": result["id"],
        "title": result.get("title", ""),
        "status": result.get("status"),
        "completed": result.get("completed"),
        "updated": result.get("updated"),
        "tasklist_id": tasklist_id,
    }


def update_task(service, task_id, tasklist_id="@default", title=None, notes=None, status=None, due=None):
    """
    Update an existing task.

    Args:
        service: Google Tasks API service object.
        task_id: The task ID to update.
        tasklist_id: The task list ID containing the task. Defaults to "@default".
        title: New title for the task. If None, keeps current title.
        notes: New notes for the task. If None, keeps current notes.
        status: New status - "needsAction" or "completed". If None, keeps current.
        due: New due date in RFC 3339 format. If None, keeps current.

    Returns:
        dict with keys: 'id', 'title', 'status', 'due', 'notes', 'completed', 'updated',
        'tasklist_id'.
    """
    current = service.tasks().get(tasklist=tasklist_id, task=task_id).execute()

    body = {
        "id": task_id,
        "title": title if title is not None else current.get("title", ""),
        "status": status if status is not None else current.get("status", "needsAction"),
    }

    effective_notes = notes if notes is not None else current.get("notes")
    if effective_notes:
        body["notes"] = effective_notes

    effective_due = due if due is not None else current.get("due")
    if effective_due:
        body["due"] = effective_due

    result = (
        service.tasks()
        .update(tasklist=tasklist_id, task=task_id, body=body)
        .execute()
    )

    return {
        "id": result["id"],
        "title": result.get("title", ""),
        "status": result.get("status"),
        "due": result.get("due"),
        "notes": result.get("notes"),
        "completed": result.get("completed"),
        "updated": result.get("updated"),
        "tasklist_id": tasklist_id,
    }


def delete_task(service, task_id, tasklist_id="@default"):
    """
    Delete a task from a task list.

    Args:
        service: Google Tasks API service object.
        task_id: The task ID to delete.
        tasklist_id: The task list ID containing the task. Defaults to "@default".

    Returns:
        dict with keys: 'task_id', 'tasklist_id', 'deleted' (bool).
    """
    service.tasks().delete(tasklist=tasklist_id, task=task_id).execute()

    return {
        "task_id": task_id,
        "tasklist_id": tasklist_id,
        "deleted": True,
    }
