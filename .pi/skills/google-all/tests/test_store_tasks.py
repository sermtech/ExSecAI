"""Offline tests for lib/store_tasks.py using an in-memory fake TasksApi."""

from datetime import datetime, timedelta, timezone

import pytest

from lib import store, store_tasks

ACCOUNT = "t@example.com"


def stamp(seconds):
    """RFC3339 time `seconds` after 2026-10-12T00:00:00Z."""
    moment = datetime(2026, 10, 12, tzinfo=timezone.utc) + timedelta(seconds=seconds)
    return moment.strftime("%Y-%m-%dT%H:%M:%S.000Z")


class FakeTasksApi:
    def __init__(self):
        self.lists = {}      # id -> title
        self.tasks = {}      # list_id -> {task_id: resource}
        self.calls = []      # (list_ids, updated_min) per changed_tasks
        self.id_calls = []
        self.fail = None

    def add_list(self, list_id, title):
        self.lists[list_id] = title
        self.tasks.setdefault(list_id, {})

    def put(self, list_id, task_id, at, **fields):
        task = {"id": task_id, "title": task_id, "status": "needsAction",
                "updated": stamp(at), "position": "0" * 19 + "1"}
        task.update(fields)
        self.tasks[list_id][task_id] = task

    def tasklists(self):
        if self.fail:
            raise self.fail
        return [{"id": i, "title": t, "updated": stamp(0)} for i, t in self.lists.items()]

    def changed_tasks(self, list_ids, updated_min):
        if self.fail:
            raise self.fail
        list_ids = list(list_ids)
        if list_ids:
            self.calls.append((list_ids, updated_min))
        return {i: [dict(t) for t in self.tasks[i].values()
                    if updated_min is None or t["updated"] >= updated_min]
                for i in list_ids}

    def task_ids(self, list_id):
        self.id_calls.append(list_id)
        return {i for i, t in self.tasks[list_id].items() if not t.get("deleted")}


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setenv("GOOGLE_ALL_STORE_DIR", str(tmp_path))
    connection = store.open_store(ACCOUNT, create=True)
    yield connection
    connection.close()


def sync(conn, api, now=None):
    if now is None:
        fn = lambda c: store_tasks.incremental(c, api)
    else:
        fn = lambda c: store_tasks.incremental(c, api, now=now)
    store.freshen(conn, "tasks", fn, max_age=0)


def ids(conn):
    return sorted((r["list_id"], r["id"]) for r in conn.execute("SELECT list_id, id FROM tasks"))


def seeded():
    api = FakeTasksApi()
    api.add_list("L1", "Work")
    api.add_list("L2", "Home")
    api.put("L1", "a", 10, title="alpha")
    api.put("L1", "b", 20)
    api.put("L2", "c", 30)
    return api


def test_first_full_sync(conn):
    api = seeded()
    sync(conn, api)
    assert ids(conn) == [("L1", "a"), ("L1", "b"), ("L2", "c")]
    assert api.calls == [(["L1", "L2"], None)]
    state = store.get_state(conn, "tasks")
    assert state["cursor"] == stamp(30)
    assert "reconciled_at" in state["extra"]
    raw = conn.execute("SELECT raw FROM tasks WHERE id='a'").fetchone()["raw"]
    assert '"alpha"' in raw


def test_incremental_picks_up_edit_and_overlap(conn):
    api = seeded()
    sync(conn, api)
    api.put("L1", "a", 100, title="alpha2")
    sync(conn, api)
    # known lists are read from cursor - 60 s
    assert api.calls[-1] == (["L1", "L2"], stamp(30 - 60))
    assert conn.execute("SELECT title FROM tasks WHERE id='a'").fetchone()["title"] == "alpha2"
    assert store.get_state(conn, "tasks")["cursor"] == stamp(100)
    # task c (updated at 30) is inside the overlap window of the next call too
    sync(conn, api)
    assert api.calls[-1][1] == stamp(100 - 60)
    assert len(ids(conn)) == 3  # idempotent re-upserts


def test_deleted_marker_removes(conn):
    api = seeded()
    sync(conn, api)
    api.put("L1", "b", 50, deleted=True)
    sync(conn, api)
    assert ids(conn) == [("L1", "a"), ("L2", "c")]


def test_removed_list_drops_its_tasks(conn):
    api = seeded()
    sync(conn, api)
    del api.lists["L2"], api.tasks["L2"]
    sync(conn, api)
    assert ids(conn) == [("L1", "a"), ("L1", "b")]
    assert [r["id"] for r in conn.execute("SELECT id FROM task_lists")] == ["L1"]


def test_new_list_fetched_in_full(conn):
    api = seeded()
    sync(conn, api)
    api.add_list("L3", "New")
    api.put("L3", "old", 1)  # older than the cursor: only a full fetch finds it
    sync(conn, api)
    assert (["L3"], None) in api.calls
    assert ("L3", "old") in ids(conn)


def test_reconcile_only_when_due(conn):
    api = seeded()
    clock = [1000.0]
    sync(conn, api, now=lambda: clock[0])
    del api.tasks["L1"]["b"]  # purged with no deleted marker
    clock[0] += 3600
    sync(conn, api, now=lambda: clock[0])
    assert ("L1", "b") in ids(conn)
    assert api.id_calls == []
    clock[0] += 86400
    sync(conn, api, now=lambda: clock[0])
    assert ("L1", "b") not in ids(conn)
    assert sorted(api.id_calls) == ["L1", "L2"]
    assert store.get_state(conn, "tasks")["extra"]["reconciled_at"] == clock[0]


def test_cursor_never_moves_backwards(conn):
    api = seeded()
    sync(conn, api)
    api.tasks = {"L1": {}, "L2": {}}
    api.put("L1", "z", 5)  # stale-looking updated, returned anyway (overlap)
    api.calls.clear()
    sync(conn, api)
    assert store.get_state(conn, "tasks")["cursor"] == stamp(30)


def test_empty_account_still_counts_as_synced(conn):
    api = FakeTasksApi()
    sync(conn, api)
    assert store.get_state(conn, "tasks")["cursor"] == store_tasks.EPOCH_CURSOR
    assert store.freshen(conn, "tasks", lambda c: pytest.fail("synced"), max_age=60) is False


def test_api_error_leaves_store_unchanged(conn):
    api = seeded()
    sync(conn, api)
    before = ids(conn)
    cursor = store.get_state(conn, "tasks")["cursor"]
    api.put("L1", "new", 200)
    api.fail = RuntimeError("boom")
    with pytest.raises(RuntimeError):
        sync(conn, api)
    assert ids(conn) == before
    state = store.get_state(conn, "tasks")
    assert state["cursor"] == cursor
    assert "boom" in state["last_error"]


def test_error_after_partial_writes_rolls_back(conn):
    api = seeded()
    sync(conn, api)
    api.put("L1", "new", 200)

    def broken_changed(list_ids, updated_min):
        raise RuntimeError("mid-sync")
    api.changed_tasks = broken_changed
    with pytest.raises(RuntimeError):
        sync(conn, api)
    assert ("L1", "new") not in ids(conn)
    assert len(conn.execute("SELECT id FROM task_lists").fetchall()) == 2


def test_open_tasks_order_and_filters(conn):
    api = FakeTasksApi()
    api.add_list("L1", "Work")
    api.add_list("L2", "Home")
    api.put("L1", "nodue", 1, position="2")
    api.put("L1", "late", 2, due="2026-12-01T00:00:00.000Z")
    api.put("L2", "soon", 3, due="2026-11-01T00:00:00.000Z")
    api.put("L1", "soon_work", 4, due="2026-11-01T00:00:00.000Z", position="1")
    api.put("L1", "nodue_first", 5, position="1")
    api.put("L1", "done", 6, status="completed", due="2026-10-15T00:00:00.000Z",
            completed=stamp(6), hidden=True)
    sync(conn, api)

    result = store_tasks.open_tasks(conn)
    # same due date: list title (Home < Work); no due last, by list then position
    assert [t["id"] for t in result["tasks"]] == [
        "soon", "soon_work", "late", "nodue_first", "nodue"]
    first = result["tasks"][0]
    assert first["listId"] == "L2" and first["listTitle"] == "Home"
    assert set(first) >= {"id", "title", "status", "due", "notes", "updated",
                          "completed", "parent", "position"}
    assert result["lists"] == [{"id": "L2", "title": "Home"}, {"id": "L1", "title": "Work"}]

    with_done = store_tasks.open_tasks(conn, include_completed=True)
    assert with_done["tasks"][0]["id"] == "done"

    before = store_tasks.open_tasks(conn, due_before="2026-11-15")
    assert [t["id"] for t in before["tasks"]] == ["soon", "soon_work"]

    only = store_tasks.open_tasks(conn, list_id="L2")
    assert [t["id"] for t in only["tasks"]] == ["soon"]
    assert only["lists"] == [{"id": "L2", "title": "Home"}]


def test_open_tasks_unknown_list(conn):
    sync(conn, seeded())
    with pytest.raises(ValueError, match="NOPE"):
        store_tasks.open_tasks(conn, list_id="NOPE")


def test_open_tasks_carry_googles_own_link(conn):
    """webViewLink comes from the stored API resource; absent stays None, never invented."""
    api = FakeTasksApi()
    api.add_list("L1", "Work")
    api.put("L1", "linked", 1, webViewLink="https://tasks.google.com/task/abc?sa=6")
    api.put("L1", "unlinked", 2)
    sync(conn, api)

    by_id = {t["id"]: t for t in store_tasks.open_tasks(conn)["tasks"]}
    assert by_id["linked"]["webViewLink"] == "https://tasks.google.com/task/abc?sa=6"
    assert by_id["unlinked"]["webViewLink"] is None
