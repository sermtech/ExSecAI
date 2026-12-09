"""
Gmail in the local store: backfill, incremental sync, reconcile, and reads.

The store holds metadata (headers, labels, snippet) for mail from the last
12 months that is not in Trash or Spam, like Gmail's default view. Bodies are
fetched once, when an agent opens a message.

Sync cursor = Gmail historyId. history.list replays changes since it; when
Google no longer has that history (404) the store reconciles from id lists
instead of re-downloading every message.
"""

import json
import re
import time
from datetime import datetime, timezone

from lib import store
from lib.gapi import QuotaPacer, batch_execute, execute, status_of

SERVICE = "gmail"
WINDOW_DAYS = 365
WINDOW_QUERY = "newer_than:%dd" % WINDOW_DAYS
METADATA_HEADERS = ["From", "To", "Cc", "Subject", "Date"]
HIDDEN_LABELS = ("TRASH", "SPAM")
# Gmail quota: 6,000 units per user per minute; stay a little under it.
UNITS_PER_MINUTE = 5400
DAY_MS = 86400 * 1000
# Rows this close to the window edge are never deleted by reconcile: Gmail's
# newer_than and internalDate can disagree by hours there.
EDGE_MARGIN_MS = 2 * DAY_MS


class HistoryExpired(Exception):
    """Google no longer has history from the stored cursor."""


class NeedsBackfill(Exception):
    """The store has no Gmail cursor yet."""


class GmailApi:
    """The Gmail calls the store makes, paced under the per-user quota."""

    def __init__(self, service, pacer=None):
        self.service = service
        self.users = service.users()
        self.pacer = pacer or QuotaPacer(UNITS_PER_MINUTE)

    def profile(self):
        self.pacer.spend(1)
        return execute(self.users.getProfile(userId="me"))

    def list_ids(self, page_token=None, label_id=None):
        """One page (up to 500) of {id, threadId} in the window, Trash/Spam excluded."""
        self.pacer.spend(5)
        params = {"userId": "me", "q": WINDOW_QUERY, "maxResults": 500}
        if page_token:
            params["pageToken"] = page_token
        if label_id:
            params["labelIds"] = [label_id]
        response = execute(self.users.messages().list(**params))
        return response.get("messages", []) or [], response.get("nextPageToken")

    def reserve(self, units):
        """Wait for quota now, so a later prepaid call does not wait (e.g. under a lock)."""
        self.pacer.spend(units)

    def get_metadata(self, ids, prepaid=False):
        """Metadata resources in input order; None for messages that are gone."""
        results = []
        for start in range(0, len(ids), 50):
            chunk = ids[start:start + 50]
            if not prepaid:
                self.pacer.spend(20 * len(chunk))
            requests = [self.users.messages().get(
                userId="me", id=message_id, format="metadata",
                metadataHeaders=METADATA_HEADERS) for message_id in chunk]
            results.extend(batch_execute(self.service, requests, missing_ok=True))
        return results

    def history_page(self, start_history_id, page_token=None, with_labels=False):
        """One history page; with_labels also returns labels.list in the same round trip."""
        self.pacer.spend(2 + (1 if with_labels else 0))
        params = {"userId": "me", "startHistoryId": start_history_id, "maxResults": 500}
        if page_token:
            params["pageToken"] = page_token
        requests = [self.users.history().list(**params)]
        if with_labels:
            requests.append(self.users.labels().list(userId="me"))
        try:
            results = batch_execute(self.service, requests)
        except Exception as exc:
            if status_of(exc) == 404:
                raise HistoryExpired(str(exc))
            raise
        labels = results[1].get("labels", []) if with_labels else None
        return results[0], labels

    def labels(self):
        self.pacer.spend(1)
        return execute(self.users.labels().list(userId="me")).get("labels", [])

    def get_full(self, message_id):
        self.pacer.spend(20)
        return execute(self.users.messages().get(userId="me", id=message_id, format="full"))


# ---------------------------------------------------------------------------
# Writing rows
# ---------------------------------------------------------------------------

def _headers(resource):
    found = {}
    for header in (resource.get("payload") or {}).get("headers", []):
        found.setdefault(header["name"].lower(), header["value"])
    return found


def _upsert(conn, resource):
    """Insert or refresh one metadata resource. Older data never overwrites newer."""
    labels = resource.get("labelIds", []) or []
    if any(label in labels for label in HIDDEN_LABELS):
        conn.execute("DELETE FROM gmail_messages WHERE id=? AND history_id <= ?",
                     (resource["id"], int(resource["historyId"])))
        return
    headers = _headers(resource)
    conn.execute(
        """INSERT INTO gmail_messages(id, thread_id, history_id, internal_date, from_addr,
               to_addrs, cc_addrs, subject, date_header, snippet, label_ids, raw)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(id) DO UPDATE SET
               thread_id=excluded.thread_id, history_id=excluded.history_id,
               label_ids=excluded.label_ids, snippet=excluded.snippet, raw=excluded.raw
           WHERE excluded.history_id >= gmail_messages.history_id""",
        (resource["id"], resource["threadId"], int(resource["historyId"]),
         int(resource.get("internalDate", 0)), headers.get("from", ""),
         headers.get("to", ""), headers.get("cc", ""), headers.get("subject", ""),
         headers.get("date", ""), resource.get("snippet", ""),
         json.dumps(sorted(labels)), json.dumps(resource)))


def _replace_labels(conn, labels):
    conn.execute("DELETE FROM gmail_labels")
    conn.executemany(
        "INSERT INTO gmail_labels(id, name, type, raw) VALUES (?,?,?,?)",
        [(label["id"], label.get("name", label["id"]), label.get("type"),
          json.dumps(label)) for label in labels])


def _change_labels(conn, message_id, record_id, add=(), remove=()):
    """Apply one history label change unless the row is newer than the record.

    Re-applying a record the row already reflects is harmless (set add/remove),
    and one record can both add and remove labels, so equal ids are applied.
    """
    row = conn.execute("SELECT label_ids, history_id FROM gmail_messages WHERE id=?",
                       (message_id,)).fetchone()
    if row is None or record_id < row["history_id"]:
        return
    labels = (set(json.loads(row["label_ids"])) | set(add)) - set(remove)
    conn.execute("UPDATE gmail_messages SET label_ids=?, history_id=? WHERE id=?",
                 (json.dumps(sorted(labels)), record_id, message_id))


# ---------------------------------------------------------------------------
# Sync
# ---------------------------------------------------------------------------

def incremental(conn, api):
    """Replay history since the cursor. Runs inside freshen's write transaction."""
    cursor = store.get_state(conn, SERVICE)["cursor"]
    if cursor is None:
        raise NeedsBackfill("Gmail has never been synced into this store. Run: "
                            "store-sync --account ACCOUNT --backfill")
    try:
        records, labels, new_cursor = [], None, None
        page_token = None
        while True:
            page, page_labels = api.history_page(cursor, page_token,
                                                 with_labels=labels is None)
            if page_labels is not None:
                labels = page_labels
            records.extend(page.get("history", []))
            new_cursor = page.get("historyId", new_cursor)
            page_token = page.get("nextPageToken")
            if not page_token:
                break
    except HistoryExpired:
        reconcile(conn, api)
        return

    added = []
    for record in records:
        record_id = int(record["id"])
        for item in record.get("messagesAdded", []):
            added.append(item["message"]["id"])
        for item in record.get("messagesDeleted", []):
            conn.execute("DELETE FROM gmail_messages WHERE id=?", (item["message"]["id"],))
        for item in record.get("labelsAdded", []):
            message_id = item["message"]["id"]
            if any(label in item["labelIds"] for label in HIDDEN_LABELS):
                conn.execute("DELETE FROM gmail_messages WHERE id=?", (message_id,))
            else:
                _change_labels(conn, message_id, record_id, add=item["labelIds"])
        for item in record.get("labelsRemoved", []):
            message_id = item["message"]["id"]
            known = conn.execute("SELECT 1 FROM gmail_messages WHERE id=?",
                                 (message_id,)).fetchone()
            if known is None and any(l in item["labelIds"] for l in HIDDEN_LABELS):
                added.append(message_id)  # restored from Trash/Spam
            else:
                _change_labels(conn, message_id, record_id, remove=item["labelIds"])

    unique_added = list(dict.fromkeys(added))
    for resource in api.get_metadata(unique_added):
        if resource is not None:
            _upsert(conn, resource)
    _replace_labels(conn, labels)
    store.set_state(conn, SERVICE, cursor=str(new_cursor or cursor))


def reconcile(conn, api):
    """Rebuild window state from id lists after the history cursor expired.

    Cheap compared with re-downloading: id lists cost 5 units per 500 ids.
    New messages get metadata; labels come from one list per label.
    """
    new_cursor = api.profile()["historyId"]
    labels = api.labels()
    listed = _list_all(api)
    membership = {}
    for label in labels:
        if label["id"] in HIDDEN_LABELS:
            continue
        for message_id in _list_all(api, label["id"]):
            membership.setdefault(message_id, set()).add(label["id"])

    window_floor = int(time.time() * 1000) - WINDOW_DAYS * DAY_MS + EDGE_MARGIN_MS
    stored = {row["id"] for row in conn.execute(
        "SELECT id FROM gmail_messages WHERE internal_date >= ?", (window_floor,))}
    for message_id in stored - set(listed):
        conn.execute("DELETE FROM gmail_messages WHERE id=?", (message_id,))

    known = {row["id"] for row in conn.execute("SELECT id FROM gmail_messages")}
    for message_id in listed:
        if message_id in known:
            conn.execute("UPDATE gmail_messages SET label_ids=?, history_id=? WHERE id=?",
                         (json.dumps(sorted(membership.get(message_id, ()))),
                          int(new_cursor), message_id))
    state = store.get_state(conn, SERVICE)
    fields = {}
    if state["backfill_complete"]:
        for resource in api.get_metadata([m for m in listed if m not in known]):
            if resource is not None:
                _upsert(conn, resource)
    else:
        # Mid-backfill, "unknown" is mostly the backfill's remaining work (up to
        # an hour of fetching, inside a read). Leave it to the backfill, restarted
        # from the newest page so mail that arrived meanwhile is fetched too.
        fields["backfill_token"] = None
    _replace_labels(conn, labels)
    extra = state["extra"]
    extra["reconciled_at"] = time.time()
    store.set_state(conn, SERVICE, cursor=str(new_cursor), extra=extra, **fields)


def _list_all(api, label_id=None):
    """Every id in the window (optionally for one label), in Gmail's order."""
    ids, page_token = [], None
    while True:
        page, page_token = api.list_ids(page_token, label_id)
        ids.extend(item["id"] for item in page)
        if not page_token:
            return ids


def backfill(conn, api, progress=None):
    """Store every message of the window, newest first. Resumable.

    Each chunk of up to 50 messages is fetched AND written inside one short
    write transaction (the quota wait happens before it). Fetching outside the
    lock would let a sync in another process replay a change for a message that
    is not stored yet (and so skip it) before this stale snapshot lands.
    """
    state = store.get_state(conn, SERVICE)
    if state["cursor"] is None:
        # Cursor FIRST: changes made while the backfill runs are replayed later.
        cursor = api.profile()["historyId"]
        labels = api.labels()
        conn.execute("BEGIN IMMEDIATE")
        _replace_labels(conn, labels)
        store.set_state(conn, SERVICE, cursor=str(cursor))
        conn.execute("COMMIT")
    if state["backfill_complete"]:
        return {"stored": _count(conn), "fetched": 0, "complete": True}

    page_token = state["backfill_token"]
    fetched = 0
    while True:
        page, next_token = api.list_ids(page_token)
        ids = [item["id"] for item in page]
        known = _known(conn, ids)
        missing = [m for m in ids if m not in known]
        for start in range(0, len(missing), 50):
            chunk = missing[start:start + 50]
            api.reserve(20 * len(chunk))
            conn.execute("BEGIN IMMEDIATE")
            try:
                for resource in api.get_metadata(chunk, prepaid=True):
                    if resource is not None:
                        _upsert(conn, resource)
                conn.execute("COMMIT")
            except BaseException:
                conn.execute("ROLLBACK")
                raise
            fetched += len(chunk)
        conn.execute("BEGIN IMMEDIATE")
        store.set_state(conn, SERVICE, backfill_token=next_token,
                        backfill_complete=0 if next_token else 1)
        conn.execute("COMMIT")
        if progress:
            progress({"stored": _count(conn), "fetched": fetched})
        if not next_token:
            return {"stored": _count(conn), "fetched": fetched, "complete": True}
        page_token = next_token


def _known(conn, ids):
    if not ids:
        return set()
    marks = ",".join("?" * len(ids))
    return {row["id"] for row in conn.execute(
        "SELECT id FROM gmail_messages WHERE id IN (%s)" % marks, ids)}


def _count(conn):
    return conn.execute("SELECT COUNT(*) FROM gmail_messages").fetchone()[0]


# ---------------------------------------------------------------------------
# Reads
# ---------------------------------------------------------------------------

def _iso(ms):
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_since(text):
    """'30m', '12h', '2d', '1w' or an ISO date/datetime -> epoch milliseconds."""
    match = re.fullmatch(r"(\d+)([mhdw])", text.strip())
    if match:
        seconds = int(match.group(1)) * {"m": 60, "h": 3600, "d": 86400, "w": 604800}[match.group(2)]
        return int((time.time() - seconds) * 1000)
    try:
        moment = datetime.fromisoformat(text.strip().replace("Z", "+00:00"))
    except ValueError:
        raise ValueError("Bad time '%s': use 30m, 12h, 2d, 1w or an ISO date" % text)
    if moment.tzinfo is None:
        moment = moment.astimezone()
    return int(moment.timestamp() * 1000)


def resolve_label(conn, name_or_id):
    row = conn.execute("SELECT id FROM gmail_labels WHERE id=? OR lower(name)=lower(?)",
                       (name_or_id, name_or_id)).fetchone()
    if row is None:
        raise ValueError("Unknown Gmail label: %s" % name_or_id)
    return row["id"]


def coverage(conn):
    state = store.get_state(conn, SERVICE)
    oldest = conn.execute("SELECT MIN(internal_date) FROM gmail_messages").fetchone()[0]
    return {"from": _iso(oldest) if oldest else None,
            "backfill_complete": bool(state["backfill_complete"]),
            "messages": _count(conn)}


def _label_names(conn):
    return {row["id"]: row["name"] for row in conn.execute("SELECT id, name FROM gmail_labels")}


def _shape(row, names):
    labels = json.loads(row["label_ids"])
    return {"id": row["id"], "threadId": row["thread_id"], "seq": row["seq"],
            "date": _iso(row["internal_date"]), "from": row["from_addr"],
            "to": row["to_addrs"], "subject": row["subject"], "snippet": row["snippet"],
            "labels": [names.get(label, label) for label in labels],
            "unread": "UNREAD" in labels}


def _filters(conn, since=None, label=None, unread=False, after_seq=None,
             sender=None, before=None):
    clauses, params = [], []
    if since:
        clauses.append("m.internal_date >= ?")
        params.append(parse_since(since))
    if before:
        clauses.append("m.internal_date < ?")
        params.append(parse_since(before))
    if label:
        clauses.append("EXISTS (SELECT 1 FROM json_each(m.label_ids) WHERE value=?)")
        params.append(resolve_label(conn, label))
    if unread:
        clauses.append("EXISTS (SELECT 1 FROM json_each(m.label_ids) WHERE value='UNREAD')")
    if after_seq is not None:
        clauses.append("m.seq > ?")
        params.append(after_seq)
    if sender:
        clauses.append("m.from_addr LIKE ?")
        params.append("%" + sender + "%")
    return clauses, params


def recent(conn, since=None, label=None, unread=False, after_seq=None, max_results=50):
    clauses, params = _filters(conn, since, label, unread, after_seq)
    where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
    order = "m.seq ASC" if after_seq is not None else "m.internal_date DESC"
    rows = conn.execute("SELECT m.* FROM gmail_messages m %s ORDER BY %s LIMIT ?"
                        % (where, order), params + [max_results]).fetchall()
    names = _label_names(conn)
    max_seq = conn.execute("SELECT COALESCE(MAX(seq), 0) FROM gmail_messages").fetchone()[0]
    return {"messages": [_shape(row, names) for row in rows], "max_seq": max_seq}


def find(conn, text, sender=None, label=None, after=None, before=None, max_results=50):
    tokens = re.findall(r"\w+", text, re.UNICODE)
    if not tokens:
        raise ValueError("--text needs at least one word")
    match = " ".join('"%s"' % token for token in tokens)
    clauses, params = _filters(conn, since=after, label=label, sender=sender, before=before)
    where = "".join(" AND " + clause for clause in clauses)
    rows = conn.execute(
        "SELECT m.* FROM gmail_fts JOIN gmail_messages m ON m.seq = gmail_fts.rowid "
        "WHERE gmail_fts MATCH ?%s ORDER BY bm25(gmail_fts), m.internal_date DESC LIMIT ?"
        % where, [match] + params + [max_results]).fetchall()
    names = _label_names(conn)
    bodies = conn.execute("SELECT COUNT(*) FROM gmail_messages WHERE body_text IS NOT NULL"
                          ).fetchone()[0]
    return {"messages": [_shape(row, names) for row in rows],
            "bodies_searchable": bodies}


def open_message(conn, api_factory, message_id, offline=False):
    """gmail-read output from the cache, or fetched once and cached."""
    from tools.gmail import shape_message

    row = conn.execute("SELECT opened_json FROM gmail_messages WHERE id=?",
                       (message_id,)).fetchone()
    if row is not None and row["opened_json"]:
        return dict(json.loads(row["opened_json"]), from_cache=True)
    if offline:
        raise ValueError("Message %s has not been opened before, so it is not cached; "
                         "drop --offline to fetch it." % message_id)
    shaped = shape_message(api_factory().get_full(message_id))
    if row is None:
        # Not in the store (older than the window, Trash/Spam): nothing to cache.
        return dict(shaped, from_cache=False)
    conn.execute("BEGIN IMMEDIATE")
    conn.execute("UPDATE gmail_messages SET opened_json=?, body_text=? WHERE id=?",
                 (json.dumps(shaped), shaped.get("body", ""), message_id))
    conn.execute("COMMIT")
    return dict(shaped, from_cache=False)
