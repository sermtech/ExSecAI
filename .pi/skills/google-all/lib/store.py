"""
Local SQLite store: one database per account, read by the store-* commands.

Google stays the truth for writes; this is a read copy kept fresh by an
incremental sync that runs before each read (sync on read). SQLite itself is
the lock: a sync runs inside BEGIN IMMEDIATE, so a second caller waits, then
finds the data fresh and skips its own sync.
"""

import json
import os
import sqlite3
import time

SCHEMA_VERSION = 1
# <ExSecAI data root>/MEMORY/google; EXSECAI_DATA_DIR names the root on each machine
# (for example ~/ExSecAI-Data).
DEFAULT_STORE_DIR = (os.environ.get("EXSECAI_DATA_DIR") or "E:/ExSecAI-Data").replace("\\", "/") + "/MEMORY/google"
BUSY_TIMEOUT_MS = 30000

SCHEMA = """
CREATE TABLE sync_state (
    service TEXT PRIMARY KEY,
    cursor TEXT,
    synced_at REAL NOT NULL DEFAULT 0,
    sync_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    backfill_token TEXT,
    backfill_complete INTEGER NOT NULL DEFAULT 0,
    extra TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE gmail_labels (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT,
    raw TEXT NOT NULL
);

CREATE TABLE gmail_messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    thread_id TEXT NOT NULL,
    history_id INTEGER NOT NULL,
    internal_date INTEGER NOT NULL,
    from_addr TEXT NOT NULL DEFAULT '',
    to_addrs TEXT NOT NULL DEFAULT '',
    cc_addrs TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '',
    date_header TEXT NOT NULL DEFAULT '',
    snippet TEXT NOT NULL DEFAULT '',
    label_ids TEXT NOT NULL DEFAULT '[]',
    body_text TEXT,
    opened_json TEXT,
    raw TEXT NOT NULL
);
CREATE INDEX gmail_messages_date ON gmail_messages(internal_date);
CREATE INDEX gmail_messages_thread ON gmail_messages(thread_id);

CREATE VIRTUAL TABLE gmail_fts USING fts5(
    subject, from_addr, to_addrs, snippet, body_text,
    content='gmail_messages', content_rowid='seq'
);
CREATE TRIGGER gmail_fts_ai AFTER INSERT ON gmail_messages BEGIN
    INSERT INTO gmail_fts(rowid, subject, from_addr, to_addrs, snippet, body_text)
    VALUES (new.seq, new.subject, new.from_addr, new.to_addrs, new.snippet, new.body_text);
END;
CREATE TRIGGER gmail_fts_ad AFTER DELETE ON gmail_messages BEGIN
    INSERT INTO gmail_fts(gmail_fts, rowid, subject, from_addr, to_addrs, snippet, body_text)
    VALUES ('delete', old.seq, old.subject, old.from_addr, old.to_addrs, old.snippet, old.body_text);
END;
CREATE TRIGGER gmail_fts_au AFTER UPDATE ON gmail_messages BEGIN
    INSERT INTO gmail_fts(gmail_fts, rowid, subject, from_addr, to_addrs, snippet, body_text)
    VALUES ('delete', old.seq, old.subject, old.from_addr, old.to_addrs, old.snippet, old.body_text);
    INSERT INTO gmail_fts(rowid, subject, from_addr, to_addrs, snippet, body_text)
    VALUES (new.seq, new.subject, new.from_addr, new.to_addrs, new.snippet, new.body_text);
END;

CREATE TABLE cal_calendars (
    id TEXT PRIMARY KEY,
    summary TEXT NOT NULL DEFAULT '',
    access_role TEXT,
    is_primary INTEGER NOT NULL DEFAULT 0,
    selected INTEGER NOT NULL DEFAULT 0,
    time_zone TEXT,
    sync_token TEXT,
    raw TEXT NOT NULL
);

CREATE TABLE cal_events (
    calendar_id TEXT NOT NULL,
    id TEXT NOT NULL,
    status TEXT,
    summary TEXT NOT NULL DEFAULT '',
    start TEXT,
    end TEXT,
    recurring_event_id TEXT,
    updated TEXT,
    raw TEXT NOT NULL,
    PRIMARY KEY (calendar_id, id)
);

CREATE TABLE task_lists (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    updated TEXT,
    raw TEXT NOT NULL
);

CREATE TABLE tasks (
    list_id TEXT NOT NULL,
    id TEXT NOT NULL,
    parent TEXT,
    position TEXT,
    title TEXT NOT NULL DEFAULT '',
    notes TEXT,
    status TEXT,
    due TEXT,
    completed TEXT,
    hidden INTEGER NOT NULL DEFAULT 0,
    updated TEXT,
    raw TEXT NOT NULL,
    PRIMARY KEY (list_id, id)
);
"""


class StoreMissing(Exception):
    """The account has no local store yet."""


class StoreSchemaMismatch(Exception):
    """The database was written by a different schema version."""


def store_dir():
    return os.environ.get("GOOGLE_ALL_STORE_DIR") or DEFAULT_STORE_DIR


def db_path(account):
    return os.path.join(store_dir(), "%s.db" % account.lower())


def exists(account):
    return os.path.exists(db_path(account))


SERVICE_TABLES = {
    "gmail": ("gmail_messages", "gmail_labels"),
    "calendar": ("cal_events", "cal_calendars"),
    "tasks": ("tasks", "task_lists"),
}


def _remove_files(path):
    for suffix in ("", "-wal", "-shm") + tuple(".%s.stale" % s for s in SERVICE_TABLES):
        if os.path.exists(path + suffix):
            os.remove(path + suffix)


def open_store(account, create=False, reset=False):
    """Open the account's store. Missing store is an error unless create.

    reset: a store from another schema version is deleted and recreated
    (store-sync --rebuild) instead of being an error.
    """
    path = db_path(account)
    if not os.path.exists(path):
        if not create:
            raise StoreMissing(
                "No local store for %s. Create it with: store-sync --account %s --backfill "
                "(Gmail takes about 3.3 minutes per 1,000 messages from the last 12 months, "
                "Google's per-user limit; run it in the background)." % (account, account))
        os.makedirs(os.path.dirname(path), exist_ok=True)
    conn = sqlite3.connect(path, timeout=BUSY_TIMEOUT_MS / 1000, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=%d" % BUSY_TIMEOUT_MS)
    conn.execute("PRAGMA journal_mode=WAL")
    version = conn.execute("PRAGMA user_version").fetchone()[0]
    if version == 0:
        conn.execute("BEGIN IMMEDIATE")
        if conn.execute("PRAGMA user_version").fetchone()[0] == 0:
            for statement in _split_sql(SCHEMA):
                conn.execute(statement)
            conn.execute("PRAGMA user_version=%d" % SCHEMA_VERSION)
        conn.execute("COMMIT")
    elif version != SCHEMA_VERSION:
        conn.close()
        if reset:
            _remove_files(path)
            return open_store(account, create=True)
        raise StoreSchemaMismatch(
            "Store %s has schema version %d, this CLI expects %d. Rebuild it (deletes "
            "and recreates the whole store): store-sync --account %s --rebuild --backfill"
            % (path, version, SCHEMA_VERSION, account))
    return conn


def _split_sql(script):
    """Split the schema into statements, keeping trigger bodies whole."""
    statements, current = [], []
    for line in script.splitlines():
        current.append(line)
        text = "\n".join(current).strip()
        if not text:
            current = []
            continue
        if sqlite3.complete_statement(text):
            statements.append(text)
            current = []
    return statements


def get_state(conn, service):
    row = conn.execute("SELECT * FROM sync_state WHERE service=?", (service,)).fetchone()
    if row is None:
        conn.execute("INSERT OR IGNORE INTO sync_state(service) VALUES (?)", (service,))
        row = conn.execute("SELECT * FROM sync_state WHERE service=?", (service,)).fetchone()
    state = dict(row)
    state["extra"] = json.loads(state["extra"])
    return state


def set_state(conn, service, **fields):
    get_state(conn, service)
    if "extra" in fields:
        fields["extra"] = json.dumps(fields["extra"])
    assignments = ", ".join("%s=?" % name for name in fields)
    conn.execute("UPDATE sync_state SET %s WHERE service=?" % assignments,
                 list(fields.values()) + [service])


def clear_service(conn, service):
    """Forget one service's rows and cursor; its next sync starts from scratch."""
    conn.execute("BEGIN IMMEDIATE")
    for table in SERVICE_TABLES[service]:
        conn.execute("DELETE FROM %s" % table)
    conn.execute("DELETE FROM sync_state WHERE service=?", (service,))
    conn.execute("COMMIT")


def _stale_marker(db_file, service):
    return "%s.%s.stale" % (db_file, service)


def mark_stale(account, service):
    """Force the next read of this service to sync. No-op if the account has no store.

    A marker file, not a database write: it never waits for the lock a long sync
    holds and never fails on a schema mismatch, so it cannot turn a write that
    already reached Google into a reported failure.
    """
    if not exists(account):
        return
    marker = _stale_marker(db_path(account), service)
    with open(marker, "a"):
        pass
    os.utime(marker, None)


def _is_fresh(conn, service, max_age):
    state = get_state(conn, service)
    if state["cursor"] is None or time.time() - state["synced_at"] >= max_age:
        return False
    db_file = conn.execute("PRAGMA database_list").fetchone()["file"]
    marker = _stale_marker(db_file, service)
    # synced_at is when the last sync STARTED, so a write made during a sync
    # (which that sync may not have seen) still counts as newer.
    return not (os.path.exists(marker) and os.path.getmtime(marker) >= state["synced_at"])


def freshen(conn, service, sync_fn, max_age=60, offline=False):
    """Run sync_fn(conn) inside one write transaction unless the data is fresh.

    sync_fn raises to abort; nothing it wrote is kept and the error is recorded
    in sync_state.last_error. Returns True if this call synced.
    """
    if offline:
        if get_state(conn, service)["cursor"] is None:
            raise StoreMissing("Nothing stored for %s yet; --offline has nothing to read. "
                               "Run store-sync first." % service)
        return False
    if _is_fresh(conn, service, max_age):
        return False
    conn.execute("BEGIN IMMEDIATE")
    try:
        if _is_fresh(conn, service, max_age):
            conn.execute("COMMIT")
            return False
        started = time.time()
        sync_fn(conn)
        conn.execute("UPDATE sync_state SET synced_at=?, sync_count=sync_count+1, "
                     "last_error=NULL WHERE service=?", (started, service))
        conn.execute("COMMIT")
    except BaseException as exc:
        conn.execute("ROLLBACK")
        set_state(conn, service, last_error="%s: %s" % (type(exc).__name__, exc))
        raise
    return True


def freshness(conn, service):
    """The synced_at the caller reports with every store read (ISO, UTC)."""
    synced_at = get_state(conn, service)["synced_at"]
    if not synced_at:
        return None
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(synced_at))
