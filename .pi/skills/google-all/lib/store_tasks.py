"""
Google Tasks in the local store: incremental sync and reads.

Tasks has no sync token, only updatedMin + showDeleted. The cursor is the
largest `updated` value Google returned (Google's clock, never ours). Each sync
re-reads from cursor - 60 s; upserts are idempotent, so the overlap is safe.
A task purged without a deleted marker (e.g. "clear completed") is caught by a
daily reconcile that compares stored ids with the live ids per list.
"""

import json
import time
from datetime import datetime, timedelta, timezone

from lib import store
from lib.gapi import batch_execute, execute

SERVICE = "tasks"
OVERLAP_SECONDS = 60
RECONCILE_SECONDS = 86400
PAGE_SIZE = 100
# Stored when an account has no tasks at all, so the store still counts as synced.
EPOCH_CURSOR = "1970-01-01T00:00:00.000Z"


class TasksApi:
    """The Tasks calls the store makes."""

    def __init__(self, service):
        self.service = service

    def tasklists(self):
        lists, token = [], None
        while True:
            params = {"maxResults": 100}
            if token:
                params["pageToken"] = token
            response = execute(self.service.tasklists().list(**params))
            lists.extend(response.get("items", []) or [])
            token = response.get("nextPageToken")
            if not token:
                return lists

    def _list_request(self, list_id, updated_min, page_token=None):
        params = {"tasklist": list_id, "maxResults": PAGE_SIZE, "showDeleted": True,
                  "showHidden": True, "showCompleted": True}
        if updated_min is not None:
            params["updatedMin"] = updated_min
        if page_token:
            params["pageToken"] = page_token
        return self.service.tasks().list(**params)

    def changed_tasks(self, list_ids, updated_min):
        """{list_id: [task, ...]}: first pages in one batch, later pages per list."""
        list_ids = list(list_ids)
        if not list_ids:
            return {}
        first = batch_execute(self.service,
                              [self._list_request(i, updated_min) for i in list_ids])
        found = {}
        for list_id, response in zip(list_ids, first):
            tasks = list(response.get("items", []) or [])
            token = response.get("nextPageToken")
            while token:
                response = execute(self._list_request(list_id, updated_min, token))
                tasks.extend(response.get("items", []) or [])
                token = response.get("nextPageToken")
            found[list_id] = tasks
        return found

    def task_ids(self, list_id):
        """Every live task id in a list (deleted ones are not listed)."""
        ids, token = set(), None
        while True:
            params = {"tasklist": list_id, "maxResults": PAGE_SIZE, "showHidden": True,
                      "showCompleted": True, "showDeleted": False,
                      "fields": "items(id),nextPageToken"}
            if token:
                params["pageToken"] = token
            response = execute(self.service.tasks().list(**params))
            ids.update(item["id"] for item in response.get("items", []) or [])
            token = response.get("nextPageToken")
            if not token:
                return ids


# ---------------------------------------------------------------------------
# Sync
# ---------------------------------------------------------------------------

def _parse(stamp):
    return datetime.fromisoformat(stamp.replace("Z", "+00:00"))


def _format(moment):
    moment = moment.astimezone(timezone.utc)
    return moment.strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % (moment.microsecond // 1000)


def _upsert(conn, list_id, task):
    if task.get("deleted"):
        conn.execute("DELETE FROM tasks WHERE list_id=? AND id=?", (list_id, task["id"]))
        return
    conn.execute(
        """INSERT INTO tasks(list_id, id, parent, position, title, notes, status, due,
               completed, hidden, updated, raw)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(list_id, id) DO UPDATE SET
               parent=excluded.parent, position=excluded.position, title=excluded.title,
               notes=excluded.notes, status=excluded.status, due=excluded.due,
               completed=excluded.completed, hidden=excluded.hidden,
               updated=excluded.updated, raw=excluded.raw""",
        (list_id, task["id"], task.get("parent"), task.get("position"),
         task.get("title", ""), task.get("notes"), task.get("status"), task.get("due"),
         task.get("completed"), 1 if task.get("hidden") else 0, task.get("updated"),
         json.dumps(task)))


def incremental(conn, api, now=time.time):
    """Bring the tasks tables up to date. Runs inside store.freshen's transaction."""
    state = store.get_state(conn, SERVICE)
    old_cursor = state["cursor"]
    extra = state["extra"]

    lists = api.tasklists()
    live_ids = [item["id"] for item in lists]
    known = {row["id"] for row in conn.execute("SELECT id FROM task_lists")}

    conn.execute("DELETE FROM task_lists")
    conn.executemany(
        "INSERT INTO task_lists(id, title, updated, raw) VALUES (?,?,?,?)",
        [(item["id"], item.get("title", ""), item.get("updated"), json.dumps(item))
         for item in lists])
    if live_ids:
        marks = ",".join("?" * len(live_ids))
        conn.execute("DELETE FROM tasks WHERE list_id NOT IN (%s)" % marks, live_ids)
    else:
        conn.execute("DELETE FROM tasks")

    new_lists = [i for i in live_ids if i not in known]
    old_lists = [i for i in live_ids if i in known]
    updated_min = None
    if old_cursor is not None:
        updated_min = _format(_parse(old_cursor) - timedelta(seconds=OVERLAP_SECONDS))

    changed = api.changed_tasks(new_lists, None)
    changed.update(api.changed_tasks(old_lists, updated_min))

    cursor = old_cursor
    for list_id, tasks in changed.items():
        for task in tasks:
            _upsert(conn, list_id, task)
            stamp = task.get("updated")
            if stamp and (cursor is None or _parse(stamp) > _parse(cursor)):
                cursor = stamp
    if cursor is None:
        cursor = EPOCH_CURSOR

    current = now()
    if old_cursor is None:
        extra["reconciled_at"] = current  # the first sync read everything, deletions included
    elif current - extra.get("reconciled_at", 0) > RECONCILE_SECONDS:
        for list_id in live_ids:
            live = api.task_ids(list_id)
            stored = [row["id"] for row in conn.execute(
                "SELECT id FROM tasks WHERE list_id=?", (list_id,))]
            for task_id in stored:
                if task_id not in live:
                    conn.execute("DELETE FROM tasks WHERE list_id=? AND id=?",
                                 (list_id, task_id))
        extra["reconciled_at"] = current

    store.set_state(conn, SERVICE, cursor=cursor, extra=extra)


# ---------------------------------------------------------------------------
# Reads
# ---------------------------------------------------------------------------

def open_tasks(conn, list_id=None, include_completed=False, due_before=None):
    """Tasks across lists (or one list), due date first, no due date last.

    due_before is an ISO date or datetime; tasks without a due date never match it.
    """
    lists = [{"id": r["id"], "title": r["title"]}
             for r in conn.execute("SELECT id, title FROM task_lists ORDER BY title, id")]
    if list_id is not None:
        lists = [item for item in lists if item["id"] == list_id]
        if not lists:
            raise ValueError("Unknown task list id: %s" % list_id)
    titles = {item["id"]: item["title"] for item in lists}

    rows = []
    for row in conn.execute("SELECT * FROM tasks"):
        if row["list_id"] not in titles:
            continue
        if not include_completed and row["status"] == "completed":
            continue
        if due_before is not None and not (row["due"] and row["due"] < due_before):
            continue
        rows.append(row)
    rows.sort(key=lambda r: (r["due"] is None, r["due"] or "", titles[r["list_id"]],
                             r["list_id"], r["position"] or ""))
    tasks = [{
        "id": r["id"], "title": r["title"], "status": r["status"], "due": r["due"],
        "notes": r["notes"], "updated": r["updated"], "completed": r["completed"],
        "parent": r["parent"], "position": r["position"],
        "listId": r["list_id"], "listTitle": titles[r["list_id"]],
        "webViewLink": json.loads(r["raw"]).get("webViewLink"),
    } for r in rows]
    return {"tasks": tasks, "lists": lists}
