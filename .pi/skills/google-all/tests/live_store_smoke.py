"""
Live check of the local store (spec 2026-10-26). NOT collected by pytest.

  uv run python -X utf8 tests/live_store_smoke.py ACCOUNT [gmail,calendar,tasks]

Needs the account's real store to exist (store-sync --backfill). It is COPIED
into a scratch folder first, so nothing here writes to the real store.
What it touches in the account: one test message INSERTED into the mailbox
(not sent), archived, then moved to Trash; one 3-day daily test series on the
primary calendar (no attendees, so nobody is notified), edited, then deleted;
one test task in the default list, completed, then deleted.
"""
import base64
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from email.message import EmailMessage

SKILL = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, SKILL)
from lib import store  # noqa: E402
from lib.services import get_service  # noqa: E402

TAG = "[google-all store test]"
RESULTS = []


def cli(*args):
    started = time.time()
    proc = subprocess.run([sys.executable, "-X", "utf8", os.path.join(SKILL, "google_cli.py")]
                          + list(args), capture_output=True, text=True, encoding="utf-8",
                          cwd=SKILL)
    out = json.loads(proc.stdout.strip().splitlines()[-1])
    out["_seconds"] = round(time.time() - started, 2)
    return out


def ok(out):
    if out["status"] != "success":
        raise AssertionError("command failed: %s" % out["error"])
    return dict(out["data"], _seconds=out["_seconds"])


def check(name, cond, detail=""):
    RESULTS.append((name, bool(cond), detail))
    print("%s  %s %s" % ("PASS" if cond else "FAIL", name, detail), flush=True)


def scratch_copy(account):
    real = store.db_path(account)
    if not os.path.exists(real):
        raise SystemExit("No real store for %s; run store-sync --backfill first" % account)
    scratch = tempfile.mkdtemp(prefix="google-all-store-")
    source = sqlite3.connect(real)
    target = sqlite3.connect(os.path.join(scratch, os.path.basename(real)))
    source.backup(target)
    source.close()
    target.close()
    os.environ["GOOGLE_ALL_STORE_DIR"] = scratch
    return scratch


def db(account):
    conn = sqlite3.connect(store.db_path(account), isolation_level=None)
    conn.row_factory = sqlite3.Row
    return conn


def gmail_state(account):
    row = db(account).execute("SELECT * FROM sync_state WHERE service='gmail'").fetchone()
    return dict(row, extra=json.loads(row["extra"]))


def calendar_checks(account, A):
    import datetime as dt
    cal = get_service("calendar", "v3", account)

    # B1: store-agenda equals Google's own expansion for 90 days, every calendar.
    t0 = dt.datetime.now(dt.timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    t1 = t0 + dt.timedelta(days=90)
    iso = lambda moment: moment.strftime("%Y-%m-%dT%H:%M:%SZ")
    first = ok(cli("store-agenda", *A, "--calendar", "all", "--from", iso(t0), "--to", iso(t1),
                   "--max-age", "0"))
    quiet = ok(cli("store-agenda", *A, "--calendar", "all", "--from", iso(t0), "--to", iso(t1),
                   "--max-age", "0"))
    check("B4 no-change calendar sync + 90-day agenda (CLI wall time)", quiet["synced_now"],
          "%.2fs, %d calendars" % (quiet["_seconds"], len(quiet["calendars"])))
    local = {}
    for e in first["events"]:
        local.setdefault(e["calendarId"], set()).add((e["id"], e["start"], e["end"]))
    diffs = 0
    for c in first["calendars"]:
        live, token = set(), None
        while True:
            r = cal.events().list(calendarId=c["id"], singleEvents=True, timeMin=iso(t0),
                                  timeMax=iso(t1), maxResults=2500, pageToken=token).execute()
            for e in r.get("items", []):
                s_, e_ = e["start"], e["end"]
                live.add((e["id"], s_.get("dateTime", s_.get("date")),
                          e_.get("dateTime", e_.get("date"))))
            token = r.get("nextPageToken")
            if not token:
                break
        mine = local.get(c["id"], set())
        if mine != live:
            diffs += 1
            print("   diff in calendar #%d: only local %s, only live %s" % (
                first["calendars"].index(c), sorted(mine - live)[:3], sorted(live - mine)[:3]))
    check("B1 store-agenda equals live expansion, 90 days, all calendars", diffs == 0,
          "%d calendars, %d instances" % (len(first["calendars"]), len(first["events"])))

    # B2: edit one instance by the id store-agenda reports; the store sees it at once.
    start = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=2)).replace(
        hour=15, minute=0, second=0, microsecond=0)
    series = cal.events().insert(calendarId="primary", body={
        "summary": TAG + " series", "recurrence": ["RRULE:FREQ=DAILY;COUNT=3"],
        "start": {"dateTime": iso(start), "timeZone": "UTC"},
        "end": {"dateTime": iso(start + dt.timedelta(hours=1)), "timeZone": "UTC"}}).execute()
    try:
        window = ["--from", iso(start - dt.timedelta(hours=1)),
                  "--to", iso(start + dt.timedelta(days=3)), "--text", TAG]
        db(account).execute("UPDATE sync_state SET synced_at=0 WHERE service='calendar'")
        seen = ok(cli("store-agenda", *A, *window))
        ids = [e["id"] for e in seen["events"]]
        check("B new series appears expanded on the next read", len(ids) == 3, str(ids))
        if len(ids) == 3:
            ok(cli("calendar-update", *A, "--event-id", ids[1], "--summary", TAG + " moved"))
            after = ok(cli("store-agenda", *A, *window))
            summaries = [e["summary"] for e in after["events"]]
            check("B2 instance edited by its store id shows at once",
                  summaries.count(TAG + " moved") == 1 and after["synced_now"], str(summaries))
    finally:
        ok(cli("calendar-delete", *A, "--event-id", series["id"]))
    gone = ok(cli("store-agenda", *A, *window))
    check("B deleted series leaves the agenda", gone["events"] == [])

    # B3: a rejected sync token resyncs that calendar only.
    db(account).execute("UPDATE cal_calendars SET sync_token='CPDAlvWDx70CEPDAlvWDx70CGAU=' "
                        "WHERE is_primary=1")
    db(account).execute("UPDATE sync_state SET synced_at=0 WHERE service='calendar'")
    bad = cli("store-agenda", *A, "--calendar", "all")
    state = db(account).execute("SELECT extra FROM sync_state WHERE service='calendar'").fetchone()
    primary = db(account).execute("SELECT id FROM cal_calendars WHERE is_primary=1").fetchone()[0]
    resets = json.loads(state[0]).get("token_resets", {})
    check("B3 bad sync token (Google answers 410): that calendar resyncs",
          bad["status"] == "success" and resets.get(primary) == 1,
          "status=%s token_resets=%s %s" % (bad["status"], resets, bad.get("error", "")[:160]))


def gmail_checks(account, A):
    gm = get_service("gmail", "v1", account)

    # Freshen once so timings below measure the steady state.
    ok(cli("store-mail-recent", *A, "--max-age", "0", "--max", "1"))
    quiet = ok(cli("store-mail-recent", *A, "--max-age", "0", "--max", "1"))
    check("A8 no-change read with a sync (CLI wall time)", quiet["synced_now"],
          "%.2fs" % quiet["_seconds"])
    cached = ok(cli("store-mail-recent", *A, "--max", "1"))
    check("A8 fresh read without a sync (CLI wall time)", not cached["synced_now"],
          "%.2fs" % cached["_seconds"])

    # A2: a new message shows up with no explicit sync.
    msg = EmailMessage()
    msg["To"] = account
    msg["From"] = account
    stamp = time.strftime("%H%M%S")
    msg["Subject"] = "%s zebra%s" % (TAG, stamp)
    msg.set_content("Store smoke body. Unique word: quokka%s" % stamp)
    inserted = gm.users().messages().insert(userId="me", body={
        "raw": base64.urlsafe_b64encode(msg.as_bytes()).decode(),
        "labelIds": ["INBOX", "UNREAD"]}).execute()
    mid = inserted["id"]
    try:
        db(account).execute("UPDATE sync_state SET synced_at=0 WHERE service='gmail'")
        recent = ok(cli("store-mail-recent", *A, "--since", "1h"))
        check("A2 inserted message appears on the next read",
              any(m["id"] == mid for m in recent["messages"]) and recent["synced_now"],
              "%.2fs" % recent["_seconds"])
        found = ok(cli("store-mail-find", *A, "--text", "zebra%s" % stamp, "--max-age", "3600"))
        check("A find by subject word", [m["id"] for m in found["messages"]] == [mid])

        # A3: archive then read immediately.
        ok(cli("gmail-modify", *A, "--message-id", mid, "--archive"))
        inbox = ok(cli("store-mail-recent", *A, "--label", "INBOX", "--since", "1h"))
        check("A3 archive then read: gone from INBOX at once",
              all(m["id"] != mid for m in inbox["messages"]) and inbox["synced_now"])

        # A7: open fetches once, then the cache; body becomes searchable.
        first = ok(cli("store-mail-open", *A, "--message-id", mid))
        second = ok(cli("store-mail-open", *A, "--message-id", mid, "--offline"))
        check("A7 open fetches once then serves the cache",
              first["from_cache"] is False and second["from_cache"] is True
              and "quokka" in second["body"])
        body = ok(cli("store-mail-find", *A, "--text", "quokka%s" % stamp, "--max-age", "3600"))
        check("A body searchable after open", [m["id"] for m in body["messages"]] == [mid])

        # A5: two readers at once run one sync.
        db(account).execute("UPDATE sync_state SET synced_at=0 WHERE service='gmail'")
        before = gmail_state(account)["sync_count"]
        with ThreadPoolExecutor(2) as pool:
            outs = list(pool.map(lambda _: cli("store-mail-recent", *A, "--max", "1"), range(2)))
        check("A5 two concurrent readers, one sync",
              all(o["status"] == "success" for o in outs)
              and gmail_state(account)["sync_count"] == before + 1,
              "sync_count %d -> %d" % (before, gmail_state(account)["sync_count"]))

        # A4: an expired cursor reconciles once, then incremental again.
        db(account).execute("UPDATE sync_state SET cursor='1', synced_at=0 WHERE service='gmail'")
        rec = ok(cli("store-mail-recent", *A, "--since", "1h"))
        state = gmail_state(account)
        check("A4 bad cursor triggers reconcile and a new cursor",
              state["cursor"] != "1" and "reconciled_at" in state["extra"]
              and any(m["id"] == mid for m in rec["messages"]),
              "%.2fs" % rec["_seconds"])
        again = ok(cli("store-mail-recent", *A, "--max-age", "0", "--max", "1"))
        check("A4 next read does not reconcile again",
              gmail_state(account)["extra"]["reconciled_at"] == state["extra"]["reconciled_at"],
              "%.2fs" % again["_seconds"])
    finally:
        gm.users().messages().trash(userId="me", id=mid).execute()

    trashed = ok(cli("store-mail-recent", *A, "--max-age", "0", "--since", "1h"))
    check("A trashed message leaves the store", all(m["id"] != mid for m in trashed["messages"]))


def tasks_checks(account, A):
    # First read of a copy with no tasks yet is the full sync.
    tasks = ok(cli("store-tasks", *A, "--max-age", "0"))
    check("C tasks read", "tasks" in tasks, "%d open, %.2fs" % (len(tasks["tasks"]), tasks["_seconds"]))
    tasks = ok(cli("store-tasks", *A, "--max-age", "0"))
    check("C4 no-change tasks sync (CLI wall time)", tasks["synced_now"], "%.2fs" % tasks["_seconds"])

    # C2/C3: create, complete, delete one test task; the store follows each write.
    title = "%s task %s" % (TAG, time.strftime("%H%M%S"))
    created = ok(cli("tasks-create", *A, "--title", title, "--notes", "store smoke test"))
    task_id = created["id"]
    try:
        listed = ok(cli("store-tasks", *A))
        check("C new task shows on the next read (write marked the store stale)",
              any(t["id"] == task_id for t in listed["tasks"]) and listed["synced_now"],
              "%.2fs" % listed["_seconds"])
        ok(cli("tasks-complete", *A, "--task-id", task_id))
        open_now = ok(cli("store-tasks", *A))
        with_done = ok(cli("store-tasks", *A, "--include-completed", "--max-age", "3600"))
        done = [t for t in with_done["tasks"] if t["id"] == task_id]
        check("C2 completed task leaves the open list",
              all(t["id"] != task_id for t in open_now["tasks"]) and open_now["synced_now"])
        check("C2 completed task kept with --include-completed",
              len(done) == 1 and done[0]["status"] == "completed")
    finally:
        ok(cli("tasks-delete", *A, "--task-id", task_id))
    gone = ok(cli("store-tasks", *A, "--include-completed"))
    check("C3 deleted task disappears", all(t["id"] != task_id for t in gone["tasks"])
          and gone["synced_now"])


def main():
    account = sys.argv[1]
    sections = (sys.argv[2] if len(sys.argv) > 2 else "gmail,calendar,tasks").split(",")
    A = ["--account", account]
    scratch = scratch_copy(account)
    print("scratch store:", scratch)
    if "gmail" in sections:
        gmail_checks(account, A)
    if "calendar" in sections:
        calendar_checks(account, A)
    if "tasks" in sections:
        tasks_checks(account, A)

    import gc
    gc.collect()  # db() connections are never closed explicitly; release the files
    shutil.rmtree(scratch, ignore_errors=True)
    if os.path.exists(scratch):
        print("WARNING: scratch store copy (mail metadata) not removed: %s" % scratch)
    failed = [name for name, passed, _ in RESULTS if not passed]
    print("\n%d checks, %d failed%s" % (len(RESULTS), len(failed),
                                         (": " + ", ".join(failed)) if failed else ""))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
