"""Offline tests for the local store core and its Gmail sync (spec 2026-10-26, part A)."""
import argparse
import json
import threading
import time

import httplib2
import pytest
from googleapiclient.errors import HttpError

import google_cli
from lib import gapi, store, store_gmail
from tests.fake_mailbox import FakeGmailApi, FakeMailbox

ACCOUNT = "me@example.com"


@pytest.fixture(autouse=True)
def store_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("GOOGLE_ALL_STORE_DIR", str(tmp_path))
    return tmp_path


@pytest.fixture
def mailbox():
    box = FakeMailbox()
    box.add("m1", subject="Board minutes", age_days=3)
    box.add("m2", subject="Budget draft", age_days=2)
    box.add("m3", subject="Lunch", age_days=1)
    box.add("old", subject="Ancient", age_days=400)
    box.add("trashed", subject="Junk", labels=("TRASH",))
    return box


def backfilled(mailbox):
    conn = store.open_store(ACCOUNT, create=True)
    store_gmail.backfill(conn, FakeGmailApi(mailbox))
    return conn


def sync(conn, mailbox):
    return store.freshen(conn, "gmail",
                         lambda c: store_gmail.incremental(c, FakeGmailApi(mailbox)),
                         max_age=0)


def ids(conn, **kw):
    return [m["id"] for m in store_gmail.recent(conn, **kw)["messages"]]


# -- Store core ---------------------------------------------------------------

def test_missing_store_is_an_error_naming_the_fix():
    with pytest.raises(store.StoreMissing, match="store-sync --account %s --backfill" % ACCOUNT):
        store.open_store(ACCOUNT)


def test_schema_mismatch_is_an_error(store_dir):
    store.open_store(ACCOUNT, create=True).execute("PRAGMA user_version=99")
    with pytest.raises(store.StoreSchemaMismatch, match="--rebuild"):
        store.open_store(ACCOUNT)


def test_fresh_store_does_not_sync_again(mailbox):
    conn = backfilled(mailbox)
    calls = []
    fn = lambda c: calls.append(1) or store_gmail.incremental(c, FakeGmailApi(mailbox))
    assert store.freshen(conn, "gmail", fn, max_age=60) is True
    assert store.freshen(conn, "gmail", fn, max_age=60) is False
    assert len(calls) == 1


def test_two_concurrent_readers_run_one_sync(mailbox):
    backfilled(mailbox).close()
    calls = []

    def slow_sync(conn):
        calls.append(1)
        time.sleep(0.5)
        store_gmail.incremental(conn, FakeGmailApi(mailbox))

    def reader():
        conn = store.open_store(ACCOUNT)
        store.freshen(conn, "gmail", slow_sync, max_age=60)
        conn.close()

    threads = [threading.Thread(target=reader) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(calls) == 1
    conn = store.open_store(ACCOUNT)
    assert store.get_state(conn, "gmail")["sync_count"] == 1


def test_failed_sync_rolls_back_and_records_the_error(mailbox):
    conn = backfilled(mailbox)
    before = ids(conn)

    def broken(c):
        c.execute("DELETE FROM gmail_messages")
        raise RuntimeError("boom")

    with pytest.raises(RuntimeError):
        store.freshen(conn, "gmail", broken, max_age=0)
    assert ids(conn) == before
    assert "boom" in store.get_state(conn, "gmail")["last_error"]


def test_offline_skips_sync_but_needs_some_data(mailbox):
    conn = store.open_store(ACCOUNT, create=True)
    with pytest.raises(store.StoreMissing):
        store.freshen(conn, "gmail", lambda c: None, offline=True)
    store_gmail.backfill(conn, FakeGmailApi(mailbox))
    called = []
    assert store.freshen(conn, "gmail", lambda c: called.append(1), offline=True) is False
    assert called == []


# -- Backfill -------------------------------------------------------------------

def test_backfill_stores_the_window_without_trash_and_pages(mailbox):
    conn = backfilled(mailbox)
    assert ids(conn) == ["m3", "m2", "m1"]
    assert mailbox.calls["list_ids"] == 2  # page size 2
    state = store.get_state(conn, "gmail")
    assert state["backfill_complete"] == 1 and state["cursor"] is not None
    assert store_gmail.coverage(conn)["backfill_complete"] is True


def test_backfill_resumes_and_skips_known_messages(mailbox):
    conn = store.open_store(ACCOUNT, create=True)
    api = FakeGmailApi(mailbox)
    real_list = api.list_ids
    pages = []

    def stop_after_one(page_token=None, label_id=None):
        if pages:
            raise RuntimeError("network died")
        pages.append(1)
        return real_list(page_token, label_id)

    api.list_ids = stop_after_one
    with pytest.raises(RuntimeError):
        store_gmail.backfill(conn, api)
    assert len(ids(conn)) == 2 and store_gmail.coverage(conn)["backfill_complete"] is False
    result = store_gmail.backfill(conn, FakeGmailApi(mailbox))
    assert result["fetched"] == 1 and ids(conn) == ["m3", "m2", "m1"]


def test_changes_during_backfill_are_replayed(mailbox):
    conn = store.open_store(ACCOUNT, create=True)
    api = FakeGmailApi(mailbox)
    real_list = api.list_ids

    def mail_arrives_mid_backfill(page_token=None, label_id=None):
        if page_token is None:
            mailbox.add("during", subject="Arrived mid-backfill")
            mailbox.modify("m1", remove=["INBOX"])
        return real_list(page_token, label_id)

    api.list_ids = mail_arrives_mid_backfill
    store_gmail.backfill(conn, api)
    sync(conn, mailbox)
    assert "during" in ids(conn)
    assert "m1" not in ids(conn, label="INBOX")


# -- Incremental ------------------------------------------------------------------

def test_new_mail_label_changes_trash_restore_and_delete(mailbox):
    conn = backfilled(mailbox)
    mailbox.add("m4", subject="New one")
    mailbox.modify("m1", remove=["INBOX"])                       # archive
    mailbox.modify("m2", add=["TRASH"], remove=["INBOX"])         # trash
    mailbox.modify("m3", remove=["UNREAD"], add=["Label_1"])      # read + label
    sync(conn, mailbox)
    assert ids(conn) == ["m4", "m3", "m1"]
    assert ids(conn, label="INBOX") == ["m4", "m3"]
    assert ids(conn, label="club/board") == ["m3"]
    assert ids(conn, unread=True) == ["m4", "m1"]

    mailbox.modify("m2", remove=["TRASH"], add=["INBOX"])         # restore
    mailbox.delete("m4")
    sync(conn, mailbox)
    assert ids(conn) == ["m3", "m2", "m1"]


def test_older_data_never_overwrites_newer(mailbox):
    conn = backfilled(mailbox)
    stale = mailbox.metadata("m1")
    mailbox.modify("m1", remove=["INBOX"])
    sync(conn, mailbox)
    conn.execute("BEGIN IMMEDIATE")
    store_gmail._upsert(conn, stale)
    conn.execute("COMMIT")
    assert "m1" not in ids(conn, label="INBOX")


def test_seq_is_never_reused_and_after_seq_is_exact(mailbox):
    conn = backfilled(mailbox)
    first = store_gmail.recent(conn)["max_seq"]
    mailbox.add("m4")
    sync(conn, mailbox)
    newest = store_gmail.recent(conn, after_seq=first)
    assert [m["id"] for m in newest["messages"]] == ["m4"]
    mailbox.delete("m4")
    mailbox.add("m5")
    sync(conn, mailbox)
    after = store_gmail.recent(conn, after_seq=newest["max_seq"])
    assert [m["id"] for m in after["messages"]] == ["m5"]
    assert after["messages"][0]["seq"] > newest["max_seq"]


def test_expired_history_reconciles_once_without_refetching_everything(mailbox):
    conn = backfilled(mailbox)
    mailbox.modify("m1", remove=["INBOX"])
    mailbox.modify("m2", add=["Label_1"])
    mailbox.delete("m3")
    mailbox.add("m4")
    mailbox.expire_history()
    old_cursor = store.get_state(conn, "gmail")["cursor"]
    metadata_calls = mailbox.calls.get("get_metadata", 0)

    sync(conn, mailbox)
    state = store.get_state(conn, "gmail")
    assert state["cursor"] != old_cursor and "reconciled_at" in state["extra"]
    assert ids(conn) == ["m4", "m2", "m1"]
    assert ids(conn, label="INBOX") == ["m4", "m2"]
    assert ids(conn, label="Club/Board") == ["m2"]
    assert mailbox.calls["get_metadata"] == metadata_calls + 1  # only m4 fetched

    reconciled_at = state["extra"]["reconciled_at"]
    mailbox.add("m5")
    sync(conn, mailbox)
    assert store.get_state(conn, "gmail")["extra"]["reconciled_at"] == reconciled_at
    assert ids(conn)[0] == "m5"


def test_incremental_without_backfill_says_what_to_run():
    conn = store.open_store(ACCOUNT, create=True)
    with pytest.raises(store_gmail.NeedsBackfill, match="--backfill"):
        sync(conn, FakeMailbox())


# -- Reads ---------------------------------------------------------------------------

def test_since_filter_and_bad_time(mailbox):
    conn = backfilled(mailbox)
    assert ids(conn, since="36h") == ["m3"]
    with pytest.raises(ValueError, match="Bad time"):
        ids(conn, since="yesterday")


def test_unknown_label_is_an_error(mailbox):
    with pytest.raises(ValueError, match="Unknown Gmail label"):
        ids(backfilled(mailbox), label="Nope")


def test_find_searches_headers_then_bodies_once_opened(mailbox):
    conn = backfilled(mailbox)
    found = store_gmail.find(conn, "budget")
    assert [m["id"] for m in found["messages"]] == ["m2"]
    assert found["bodies_searchable"] == 0
    mailbox.messages["m1"]["body"] = "the office roof estimate"
    store_gmail.open_message(conn, lambda: FakeGmailApi(mailbox), "m1")
    found = store_gmail.find(conn, "roof estimate")
    assert [m["id"] for m in found["messages"]] == ["m1"]
    assert found["bodies_searchable"] == 1
    with pytest.raises(ValueError):
        store_gmail.find(conn, "  ?! ")


def test_open_fetches_once_then_serves_the_cache(mailbox):
    conn = backfilled(mailbox)
    factory = lambda: FakeGmailApi(mailbox)
    first = store_gmail.open_message(conn, factory, "m2")
    second = store_gmail.open_message(conn, factory, "m2")
    assert mailbox.calls["get_full"] == 1
    assert first["from_cache"] is False and second["from_cache"] is True
    assert second["subject"] == "Budget draft" and second["body"] == "hello body"
    with pytest.raises(ValueError, match="not cached"):
        store_gmail.open_message(conn, factory, "m1", offline=True)


# -- CLI: write invalidation, errors ---------------------------------------------------

def _args(command, **kw):
    return argparse.Namespace(command=command, account=ACCOUNT, **kw)


def test_writes_mark_the_service_stale_reads_do_not(mailbox):
    conn = backfilled(mailbox)
    sync(conn, mailbox)
    for command in ("gmail-search", "gmail-read", "store-mail-recent", "calendar-create"):
        google_cli._invalidate_store(_args(command))
    assert store._is_fresh(conn, "gmail", 60)
    google_cli._invalidate_store(_args("gmail-modify"))
    assert not store._is_fresh(conn, "gmail", 60)
    sync(conn, mailbox)
    assert store._is_fresh(conn, "gmail", 60)


def test_marking_stale_never_waits_for_a_sync_holding_the_lock(mailbox):
    conn = backfilled(mailbox)
    sync(conn, mailbox)
    holder = store.open_store(ACCOUNT)
    holder.execute("BEGIN IMMEDIATE")  # a long sync in another process
    started = time.time()
    store.mark_stale(ACCOUNT, "gmail")
    assert time.time() - started < 1
    holder.execute("ROLLBACK")
    assert not store._is_fresh(conn, "gmail", 60)


def test_a_write_during_a_sync_still_forces_the_next_sync(mailbox):
    conn = backfilled(mailbox)

    def sync_then_write(c):
        store_gmail.incremental(c, FakeGmailApi(mailbox))
        time.sleep(0.05)
        store.mark_stale(ACCOUNT, "gmail")  # lands after the sync read Google

    store.freshen(conn, "gmail", sync_then_write, max_age=0)
    assert not store._is_fresh(conn, "gmail", 60)


def test_a_done_write_is_never_reported_as_failed(monkeypatch):
    monkeypatch.setitem(google_cli.COMMAND_DISPATCH, "gmail-send",
                        lambda args: {"messageId": "sent-1"})
    monkeypatch.setattr(google_cli, "_invalidate_store",
                        lambda args: (_ for _ in ()).throw(OSError("disk full")))
    result = google_cli._run_command(_args("gmail-send"))
    assert result["messageId"] == "sent-1" and "disk full" in result["store_stale_error"]


def test_rebuild_resets_a_store_from_another_schema(store_dir):
    old = store.open_store(ACCOUNT, create=True)
    old.execute("PRAGMA user_version=99")
    old.close()
    conn = store.open_store(ACCOUNT, create=True, reset=True)
    assert conn.execute("PRAGMA user_version").fetchone()[0] == store.SCHEMA_VERSION


def test_clear_service_forgets_only_that_service(mailbox):
    conn = backfilled(mailbox)
    conn.execute("INSERT INTO task_lists(id, title, raw) VALUES ('l1', 'L', '{}')")
    store.clear_service(conn, "gmail")
    assert ids(conn) == [] and store.get_state(conn, "gmail")["cursor"] is None
    assert conn.execute("SELECT COUNT(*) FROM task_lists").fetchone()[0] == 1


def test_change_between_backfill_fetch_and_commit_is_not_lost(mailbox):
    """A sync in another process must not replay a change before the row exists."""
    conn = store.open_store(ACCOUNT, create=True)
    api = FakeGmailApi(mailbox)
    outcome = {}

    def other_process_sync():
        other = store.open_store(ACCOUNT)
        store.freshen(other, "gmail",
                      lambda c: store_gmail.incremental(c, FakeGmailApi(mailbox)), max_age=0)
        other.close()

    def fetch_then_change(chunk):
        snapshot = [mailbox.metadata(m) for m in chunk]
        if "m1" in chunk and not outcome:
            mailbox.modify("m1", remove=["INBOX"])   # archived after our fetch
            mailbox.delete("m2")                     # deleted after our fetch
            thread = threading.Thread(target=other_process_sync)
            thread.start()
            thread.join(0.5)
            outcome["thread"] = thread
        return snapshot

    api.on_get_metadata = fetch_then_change
    mailbox.page_size = 10
    store_gmail.backfill(conn, api)
    outcome["thread"].join()
    sync(conn, mailbox)
    assert "m1" not in ids(conn, label="INBOX")
    assert "m2" not in ids(conn)


def test_write_without_a_store_creates_nothing(store_dir):
    google_cli._invalidate_store(_args("gmail-modify"))
    assert list(store_dir.iterdir()) == []


def test_archive_then_read_never_shows_the_old_state(mailbox, monkeypatch):
    conn = backfilled(mailbox)
    sync(conn, mailbox)
    monkeypatch.setattr(google_cli, "_store_syncers", lambda account: {
        "gmail": lambda c: store_gmail.incremental(c, FakeGmailApi(mailbox))})
    monkeypatch.setitem(google_cli.COMMAND_DISPATCH, "gmail-modify",
                        lambda args: mailbox.modify("m3", remove=["INBOX"]))
    google_cli._run_command(_args("gmail-modify"))
    result = google_cli._dispatch_store_mail_recent(_args(
        "store-mail-recent", max_age=60, offline=False, since=None, label="INBOX",
        unread=False, after_seq=None, max=50))
    assert [m["id"] for m in result["messages"]] == ["m2", "m1"]
    assert result["synced_now"] is True


def test_dead_token_is_an_error_with_browser_fallback_and_offline_still_reads(
        mailbox, monkeypatch):
    conn = backfilled(mailbox)
    sync(conn, mailbox)
    conn.execute("UPDATE sync_state SET synced_at=0")

    def revoked(c):
        raise RuntimeError("('invalid_grant: Token has been expired or revoked.')")

    monkeypatch.setattr(google_cli, "_store_syncers", lambda account: {"gmail": revoked})
    read = dict(max_age=60, since=None, label=None, unread=False, after_seq=None, max=50)
    with pytest.raises(RuntimeError) as caught:
        google_cli._dispatch_store_mail_recent(_args("store-mail-recent", offline=False, **read))
    payload = google_cli._error_payload(caught.value, ACCOUNT)
    assert payload["status"] == "error" and "browser_fallback" in payload
    result = google_cli._dispatch_store_mail_recent(_args("store-mail-recent", offline=True, **read))
    assert len(result["messages"]) == 3 and result["synced_now"] is False


# -- gapi helpers --------------------------------------------------------------------

def _http_error(status, reason=""):
    return HttpError(httplib2.Response({"status": status}),
                     json.dumps({"error": {"message": reason}}).encode())


class FakeBatch:
    def __init__(self, callback, outcomes):
        self.callback, self.outcomes, self.items = callback, outcomes, []

    def add(self, request, request_id):
        self.items.append((request, request_id))

    def execute(self):
        for request, request_id in self.items:
            outcome = self.outcomes[request].pop(0)
            if isinstance(outcome, Exception):
                self.callback(request_id, None, outcome)
            else:
                self.callback(request_id, outcome, None)


class FakeService:
    def __init__(self, outcomes):
        self.outcomes, self.batches = outcomes, 0

    def new_batch_http_request(self, callback):
        self.batches += 1
        return FakeBatch(callback, self.outcomes)


def test_batch_execute_retries_rate_limits_and_maps_missing(monkeypatch):
    monkeypatch.setattr(gapi, "_sleep_backoff", lambda attempt: None)
    service = FakeService({"a": [_http_error(429), "A"], "b": ["B"],
                           "gone": [_http_error(404)]})
    assert gapi.batch_execute(service, ["a", "b", "gone"], missing_ok=True) == ["A", "B", None]
    assert service.batches == 2


def test_batch_execute_raises_other_errors():
    service = FakeService({"a": [_http_error(400, "bad request")]})
    with pytest.raises(HttpError):
        gapi.batch_execute(service, ["a"])
    service = FakeService({"a": [_http_error(404)]})
    with pytest.raises(HttpError):
        gapi.batch_execute(service, ["a"])


def test_quota_pacer_waits_for_the_window():
    now = [0.0]
    slept = []

    def sleep(seconds):
        slept.append(seconds)
        now[0] += seconds

    pacer = gapi.QuotaPacer(100, clock=lambda: now[0], sleep=sleep)
    pacer.spend(60)
    pacer.spend(40)
    pacer.spend(10)
    assert slept and now[0] >= 60


def test_expired_cursor_mid_backfill_leaves_fetching_to_the_backfill(mailbox):
    conn = store.open_store(ACCOUNT, create=True)
    api = FakeGmailApi(mailbox)
    real_list = api.list_ids

    def one_page_only(page_token=None, label_id=None):
        if page_token is not None and label_id is None:
            raise RuntimeError("stopped")
        return real_list(page_token, label_id)

    api.list_ids = one_page_only
    with pytest.raises(RuntimeError):
        store_gmail.backfill(conn, api)
    assert ids(conn) == ["m3", "m2"]
    mailbox.add("new", subject="Arrived while paused")
    mailbox.expire_history()
    fetches = mailbox.calls.get("get_metadata", 0)
    sync(conn, mailbox)
    assert mailbox.calls["get_metadata"] == fetches  # nothing fetched inside the read
    assert store.get_state(conn, "gmail")["backfill_token"] is None
    store_gmail.backfill(conn, FakeGmailApi(mailbox))
    assert ids(conn) == ["new", "m3", "m2", "m1"]
