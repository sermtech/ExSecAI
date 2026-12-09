"""
Google Workspace CLI -- unified command-line interface.

Usage:
    python google_cli.py <command> [options]
    python google_cli.py --help

All commands that call a Google API require --account EMAIL.
Output is always JSON to stdout:
    {"status": "success", "data": {...}}
    {"status": "error", "error": "message"}

Batch mode: pipe JSON lines to stdin via the 'batch' subcommand.
Each line: {"command": "...", "args": {...}}
One JSON result per line on stdout.
"""

import sys
import json
import argparse


# Services the CLI actually implements. authorize() defaults to these so we
# never request scopes for APIs that aren't enabled in the user's Cloud
# project (which makes Google reject the consent with Error 400).
DEFAULT_SERVICE_SCOPES = ["gmail", "calendar", "drive", "docs", "sheets", "tasks"]


# ---------------------------------------------------------------------------
# Dispatch helpers -- lazy imports keep startup fast
# ---------------------------------------------------------------------------

def _dispatch_authorize(args):
    from lib.auth import authorize
    from lib.scopes import get_scopes_for_services

    if args.scopes:
        service_names = [s.strip() for s in args.scopes.split(",")]
        scopes = get_scopes_for_services(service_names)
    else:
        scopes = get_scopes_for_services(DEFAULT_SERVICE_SCOPES)

    authorize(args.email, scopes)
    return {"authorized": args.email, "scopes": scopes}


def _dispatch_auth_status(args):
    from lib.auth import check_auth
    return check_auth(args.email)


def _dispatch_list_accounts(args):
    from lib.auth import list_accounts
    accounts = list_accounts()
    return {"accounts": accounts, "count": len(accounts)}


# -- Gmail -----------------------------------------------------------------

def _gmail_service(account):
    from lib.services import get_service
    return get_service("gmail", "v1", account)


def _dispatch_gmail_search(args):
    from tools.gmail import search_messages
    svc = _gmail_service(args.account)
    return search_messages(svc, args.query, max_results=args.max_results,
                           page_token=args.page_token)


def _dispatch_gmail_read(args):
    from tools.gmail import get_message
    svc = _gmail_service(args.account)
    return get_message(svc, args.message_id)


def _compose_args(args):
    """Collect the composing options shared by gmail-draft and gmail-send."""
    return dict(
        subject=args.subject,
        body=args.body,
        body_file=args.body_file,
        body_format=args.body_format,
        style=args.style,
        to=args.to,
        cc=args.cc,
        bcc=args.bcc,
        from_email=args.from_email,
        signature=args.signature,
        reply_to=args.reply_to,
        reply_all=args.reply_all,
        quote=args.quote,
        thread_id=args.thread_id,
        in_reply_to=args.in_reply_to,
        references=args.references,
        attachments=args.attach,
    )


def _dispatch_gmail_draft(args):
    from tools.gmail import create_draft
    svc = _gmail_service(args.account)
    return create_draft(svc, dry_run=args.dry_run, out_dir=args.out, **_compose_args(args))


def _dispatch_gmail_send(args):
    from tools.gmail import send_message
    svc = _gmail_service(args.account)
    return send_message(svc, dry_run=args.dry_run, out_dir=args.out, **_compose_args(args))


def _dispatch_gmail_download_attachment(args):
    from tools.gmail import download_attachment
    svc = _gmail_service(args.account)
    return download_attachment(
        svc,
        message_id=args.message_id,
        output_dir=args.output_dir,
        attachment_id=args.attachment_id,
        filename=args.filename,
    )


def _dispatch_gmail_thread(args):
    from tools.gmail import get_thread
    svc = _gmail_service(args.account)
    return get_thread(svc, args.thread_id)


def _dispatch_gmail_labels(args):
    from tools.gmail import list_labels
    svc = _gmail_service(args.account)
    return list_labels(svc)


def _dispatch_gmail_drafts_list(args):
    from tools.gmail import list_drafts
    svc = _gmail_service(args.account)
    return list_drafts(svc, query=args.query, max_results=args.max_results)


def _dispatch_gmail_draft_get(args):
    from tools.gmail import get_draft
    svc = _gmail_service(args.account)
    return get_draft(svc, args.draft_id)


def _dispatch_gmail_draft_update(args):
    from tools.gmail import update_draft
    svc = _gmail_service(args.account)
    return update_draft(
        svc,
        args.draft_id,
        subject=args.subject,
        body=args.body,
        body_file=args.body_file,
        body_format=args.body_format,
        style=args.style,
        to=args.to,
        cc=args.cc,
        bcc=args.bcc,
        from_email=args.from_email,
        signature=args.signature,
        attachments=args.attach,
        no_attachments=args.no_attachments,
    )


def _dispatch_gmail_draft_delete(args):
    from tools.gmail import delete_draft
    svc = _gmail_service(args.account)
    return delete_draft(svc, args.draft_id)


def _dispatch_gmail_draft_send(args):
    from tools.gmail import send_draft
    svc = _gmail_service(args.account)
    return send_draft(svc, args.draft_id)


def _dispatch_gmail_modify(args):
    from tools.gmail import modify_messages
    svc = _gmail_service(args.account)
    return modify_messages(
        svc,
        message_ids=args.message_id,
        thread_ids=args.thread_id,
        query=args.query,
        max_results=args.max,
        add=args.add,
        remove=args.remove,
        archive=args.archive,
        star=args.star,
        unstar=args.unstar,
        read=args.read,
        unread=args.unread,
        dry_run=args.dry_run,
    )


def _dispatch_gmail_trash(args):
    from tools.gmail import trash
    svc = _gmail_service(args.account)
    return trash(svc, message_id=args.message_id, thread_id=args.thread_id)


def _dispatch_gmail_untrash(args):
    from tools.gmail import trash
    svc = _gmail_service(args.account)
    return trash(svc, message_id=args.message_id, thread_id=args.thread_id, restore=True)


def _dispatch_gmail_label_create(args):
    from tools.gmail import create_label
    svc = _gmail_service(args.account)
    return create_label(svc, args.name)


# -- Calendar --------------------------------------------------------------

def _calendar_service(account):
    from lib.services import get_service
    return get_service("calendar", "v3", account)


def _dispatch_calendar_list(args):
    from tools.calendar import list_events
    svc = _calendar_service(args.account)
    return list_events(
        svc,
        time_min=args.time_min,
        time_max=args.time_max,
        max_results=args.max_results,
        calendar_id=args.calendar_id,
        query=args.query,
    )


def _dispatch_calendar_create(args):
    from tools.calendar import create_event
    svc = _calendar_service(args.account)
    attendees = None
    if args.attendees:
        attendees = [e.strip() for e in args.attendees.split(",")]
    return create_event(
        svc,
        summary=args.summary,
        start=args.start,
        end=args.end,
        description=args.description,
        location=args.location,
        calendar_id=args.calendar_id,
        attendees=attendees,
        timezone=args.timezone,
    )


def _dispatch_calendar_get(args):
    from tools.calendar import get_event
    svc = _calendar_service(args.account)
    return get_event(svc, args.event_id, calendar_id=args.calendar_id)


def _dispatch_calendar_delete(args):
    from tools.calendar import delete_event
    svc = _calendar_service(args.account)
    return delete_event(svc, args.event_id, calendar_id=args.calendar_id)


def _dispatch_calendar_update(args):
    from tools.calendar import update_event
    svc = _calendar_service(args.account)
    attendees = None
    if args.attendees:
        attendees = [e.strip() for e in args.attendees.split(",")]
    return update_event(
        svc,
        event_id=args.event_id,
        calendar_id=args.calendar_id,
        summary=args.summary,
        start=args.start,
        end=args.end,
        description=args.description,
        location=args.location,
        attendees=attendees,
        timezone=args.timezone,
    )


def _dispatch_calendar_calendars(args):
    from tools.calendar import list_calendars
    svc = _calendar_service(args.account)
    return list_calendars(svc)


def _dispatch_calendar_new(args):
    from tools.calendar import create_calendar
    svc = _calendar_service(args.account)
    return create_calendar(
        svc,
        summary=args.summary,
        description=args.description,
        timezone=args.timezone,
    )


# -- Drive ------------------------------------------------------------------

def _drive_service(account):
    from lib.services import get_service
    return get_service("drive", "v3", account)


def _dispatch_drive_search(args):
    from tools.drive import search_files
    svc = _drive_service(args.account)
    return search_files(svc, args.query, max_results=args.max_results)


def _dispatch_drive_list(args):
    from tools.drive import list_files
    svc = _drive_service(args.account)
    return list_files(svc, folder_id=args.folder_id, max_results=args.max_results)


def _dispatch_drive_get(args):
    from tools.drive import get_file_content
    svc = _drive_service(args.account)
    return get_file_content(svc, args.file_id)


def _dispatch_drive_download(args):
    from tools.drive import download_file
    svc = _drive_service(args.account)
    return download_file(
        svc,
        file_id=args.file_id,
        output_path=args.output_path,
        output_dir=args.output_dir,
        export_format=args.export_format,
    )


def _dispatch_drive_share(args):
    from tools.drive import share_file
    svc = _drive_service(args.account)
    return share_file(svc, args.file_id, args.email, role=args.role)


def _dispatch_drive_upload(args):
    from tools.drive import upload_file
    svc = _drive_service(args.account)
    return upload_file(svc, args.file, folder_id=args.folder_id, name=args.name,
                       convert=args.convert, if_exists=args.if_exists)


def _dispatch_drive_update_content(args):
    from tools.drive import update_file_content
    svc = _drive_service(args.account)
    return update_file_content(svc, args.file_id, args.file)


def _dispatch_drive_mkdir(args):
    from tools.drive import make_folder
    svc = _drive_service(args.account)
    return make_folder(svc, args.name, parent_id=args.parent_id)


def _dispatch_drive_copy(args):
    from tools.drive import copy_file
    svc = _drive_service(args.account)
    return copy_file(svc, args.file_id, name=args.name, folder_id=args.folder_id,
                     recursive=args.recursive)


def _dispatch_drive_move(args):
    from tools.drive import move_file
    svc = _drive_service(args.account)
    return move_file(svc, args.file_id, args.folder_id)


def _dispatch_drive_rename(args):
    from tools.drive import rename_file
    svc = _drive_service(args.account)
    return rename_file(svc, args.file_id, args.name)


def _dispatch_drive_trash(args):
    from tools.drive import trash_file
    svc = _drive_service(args.account)
    return trash_file(svc, args.file_id, restore=args.restore)


def _dispatch_drive_comments(args):
    from tools.drive import list_comments
    svc = _drive_service(args.account)
    return list_comments(svc, args.file_id, include_resolved=args.include_resolved)


def _dispatch_drive_comment_reply(args):
    from tools.drive import reply_comment
    svc = _drive_service(args.account)
    return reply_comment(svc, args.file_id, args.comment_id, args.content,
                         resolve=args.resolve)


# -- Docs -------------------------------------------------------------------

def _docs_service(account):
    from lib.services import get_service
    return get_service("docs", "v1", account)


def _dispatch_docs_get(args):
    from tools.docs import get_document
    svc = _docs_service(args.account)
    return get_document(svc, args.document_id)


def _dispatch_docs_create(args):
    from tools.docs import create_document
    svc = _docs_service(args.account)
    return create_document(svc, args.title, content=args.content)


def _dispatch_docs_insert(args):
    from tools.docs import insert_text
    svc = _docs_service(args.account)
    return insert_text(svc, args.document_id, args.text, index=args.index)


def _dispatch_docs_append(args):
    from tools.docs import append_text
    svc = _docs_service(args.account)
    return append_text(svc, args.document_id, args.text)


def _dispatch_docs_replace(args):
    from tools.docs import find_and_replace
    svc = _docs_service(args.account)
    return find_and_replace(
        svc, args.document_id, args.find, args.replace,
        match_case=args.match_case,
    )


# -- Sheets -----------------------------------------------------------------

def _sheets_service(account):
    from lib.services import get_service
    return get_service("sheets", "v4", account)


def _dispatch_sheets_read(args):
    from tools.sheets import read_values
    svc = _sheets_service(args.account)
    return read_values(svc, args.spreadsheet_id, args.range)


def _dispatch_sheets_write(args):
    from tools.sheets import write_values
    svc = _sheets_service(args.account)
    return write_values(svc, args.spreadsheet_id, args.range, args.values,
                        value_input_option=args.value_input_option)


def _dispatch_sheets_get(args):
    from tools.sheets import get_spreadsheet
    svc = _sheets_service(args.account)
    return get_spreadsheet(svc, args.spreadsheet_id)


def _dispatch_sheets_create(args):
    from tools.sheets import create_spreadsheet
    svc = _sheets_service(args.account)
    sheet_names = None
    if args.sheet_names:
        sheet_names = [s.strip() for s in args.sheet_names.split(",")]
    return create_spreadsheet(svc, args.title, sheet_names=sheet_names)


def _dispatch_sheets_clear(args):
    from tools.sheets import clear_values
    svc = _sheets_service(args.account)
    return clear_values(svc, args.spreadsheet_id, args.range)


def _dispatch_sheets_append(args):
    from tools.sheets import append_values
    svc = _sheets_service(args.account)
    return append_values(svc, args.spreadsheet_id, args.range, args.values,
                         value_input_option=args.value_input_option)


# -- YouTube ----------------------------------------------------------------

def _youtube_service(account):
    from lib.services import get_service
    return get_service("youtube", "v3", account)


def _dispatch_youtube_playlists(args):
    from tools.youtube import list_playlists
    svc = _youtube_service(args.account)
    return list_playlists(svc, max_results=args.max_results)


def _dispatch_youtube_playlist_get(args):
    from tools.youtube import get_playlist
    svc = _youtube_service(args.account)
    return get_playlist(svc, args.playlist_id)


def _dispatch_youtube_playlist_items(args):
    from tools.youtube import get_playlist_items
    svc = _youtube_service(args.account)
    max_results = args.max_results if args.max_results > 0 else None
    return get_playlist_items(svc, args.playlist_id, max_results=max_results)


def _dispatch_youtube_playlist_item_remove(args):
    from tools.youtube import remove_playlist_item
    svc = _youtube_service(args.account)
    return remove_playlist_item(svc, args.playlist_id, args.video_id)


# -- Tasks ------------------------------------------------------------------

def _tasks_service(account):
    from lib.services import get_service
    return get_service("tasks", "v1", account)


def _dispatch_tasks_lists(args):
    from tools.tasks import list_tasklists
    svc = _tasks_service(args.account)
    return list_tasklists(svc)


def _dispatch_tasks_list(args):
    from tools.tasks import list_tasks
    svc = _tasks_service(args.account)
    return list_tasks(
        svc,
        tasklist_id=args.tasklist_id,
        max_results=args.max_results,
        show_completed=args.show_completed,
        show_hidden=args.show_hidden,
    )


def _dispatch_tasks_create(args):
    from tools.tasks import create_task
    svc = _tasks_service(args.account)
    return create_task(
        svc,
        title=args.title,
        notes=args.notes,
        due=args.due,
        tasklist_id=args.tasklist_id,
        parent=args.parent,
    )


def _dispatch_tasks_complete(args):
    from tools.tasks import complete_task
    svc = _tasks_service(args.account)
    return complete_task(svc, args.task_id, tasklist_id=args.tasklist_id)


def _dispatch_tasks_update(args):
    from tools.tasks import update_task
    svc = _tasks_service(args.account)
    return update_task(
        svc,
        task_id=args.task_id,
        tasklist_id=args.tasklist_id,
        title=args.title,
        notes=args.notes,
        status=args.status,
        due=args.due,
    )


def _dispatch_tasks_delete(args):
    from tools.tasks import delete_task
    svc = _tasks_service(args.account)
    return delete_task(svc, args.task_id, tasklist_id=args.tasklist_id)


# ---------------------------------------------------------------------------
# Command table -- maps command name to handler
# ---------------------------------------------------------------------------

# -- Local store ------------------------------------------------------------

# Commands that only read Google. Every other gmail-/calendar-/tasks- command
# marks that service's store stale, so a command added later is safe by default.
READ_ONLY_COMMANDS = {
    "gmail-search", "gmail-read", "gmail-thread", "gmail-labels",
    "gmail-download-attachment", "gmail-drafts-list", "gmail-draft-get",
    "calendar-list", "calendar-get", "calendar-calendars",
    "tasks-lists", "tasks-list",
}
STORE_SERVICES = ("gmail", "calendar", "tasks")


def _invalidate_store(args):
    """After a successful write, force the next store read of that service to sync."""
    service = args.command.split("-", 1)[0]
    if service in STORE_SERVICES and args.command not in READ_ONLY_COMMANDS:
        from lib import store
        store.mark_stale(args.account, service)


def _run_command(args):
    result = COMMAND_DISPATCH[args.command](args)
    try:
        _invalidate_store(args)
    except Exception as exc:
        # The write already reached Google: reporting failure would invite a
        # duplicate send. Say the store may be stale, alongside the success.
        warning = "local store not marked stale (%s: %s); use --max-age 0 on the next read" % (
            type(exc).__name__, exc)
        if isinstance(result, dict):
            result = dict(result, store_stale_error=warning)
        else:
            sys.stderr.write(warning + "\n")
    return result


def _gmail_api(account):
    from lib.store_gmail import GmailApi
    return GmailApi(_gmail_service(account))


def _store_syncers(account):
    """service -> fn(conn) running its incremental sync. Services appear here as built."""
    from lib import store_calendar, store_gmail, store_tasks
    return {
        "gmail": lambda conn: store_gmail.incremental(conn, _gmail_api(account)),
        "calendar": lambda conn: store_calendar.incremental(
            conn, store_calendar.CalendarApi(_calendar_service(account))),
        "tasks": lambda conn: store_tasks.incremental(
            conn, store_tasks.TasksApi(_tasks_service(account))),
    }


def _store_read(args, service):
    """Open the store and sync the service first unless fresh (or --offline)."""
    from lib import store
    conn = store.open_store(args.account)
    synced = store.freshen(conn, service, _store_syncers(args.account)[service],
                           max_age=args.max_age, offline=args.offline)
    return conn, {"synced_at": store.freshness(conn, service), "synced_now": synced}


def _dispatch_store_sync(args):
    from lib import store, store_gmail
    syncers = _store_syncers(args.account)
    services = list(syncers) if args.service == "all" else [args.service]
    unknown = [s for s in services if s not in syncers]
    if unknown:
        raise ValueError("Store sync for %s is not built yet" % ", ".join(unknown))
    conn = store.open_store(args.account, create=args.backfill or args.rebuild,
                            reset=args.rebuild)
    report = {}
    for service in services:
        if args.rebuild:
            store.clear_service(conn, service)
        if service == "gmail" and (args.backfill or args.rebuild):

            def progress(info):
                sys.stderr.write(json.dumps({"gmail_backfill": info}) + "\n")
                sys.stderr.flush()
            report[service] = store_gmail.backfill(conn, _gmail_api(args.account), progress)
        store.freshen(conn, service, syncers[service], max_age=0)
        report.setdefault(service, {})["synced_at"] = store.freshness(conn, service)
    if "gmail" in services:
        report["gmail"]["coverage"] = store_gmail.coverage(conn)
    return report


def _dispatch_store_status(args):
    import os
    from lib import store
    conn = store.open_store(args.account)
    services = {}
    for service in STORE_SERVICES:
        state = store.get_state(conn, service)
        services[service] = {
            "synced_at": store.freshness(conn, service),
            "sync_count": state["sync_count"],
            "has_cursor": state["cursor"] is not None,
            "last_error": state["last_error"],
            "backfill_complete": bool(state["backfill_complete"]),
            "extra": state["extra"],
        }
    counts = {table: conn.execute("SELECT COUNT(*) FROM %s" % table).fetchone()[0]
              for table in ("gmail_messages", "gmail_labels", "cal_calendars",
                            "cal_events", "task_lists", "tasks")}
    opened = conn.execute("SELECT COUNT(*) FROM gmail_messages WHERE opened_json IS NOT NULL"
                          ).fetchone()[0]
    return {"path": store.db_path(args.account),
            "size_mb": round(os.path.getsize(store.db_path(args.account)) / 1e6, 1),
            "services": services, "rows": counts, "opened_messages": opened}


def _dispatch_store_mail_recent(args):
    from lib import store_gmail
    conn, fresh = _store_read(args, "gmail")
    result = store_gmail.recent(conn, since=args.since, label=args.label, unread=args.unread,
                                after_seq=args.after_seq, max_results=args.max)
    return dict(result, coverage=store_gmail.coverage(conn), **fresh)


def _dispatch_store_mail_find(args):
    from lib import store_gmail
    conn, fresh = _store_read(args, "gmail")
    result = store_gmail.find(conn, args.text, sender=args.sender, label=args.label,
                              after=args.after, before=args.before, max_results=args.max)
    return dict(result, coverage=store_gmail.coverage(conn), **fresh)


def _dispatch_store_agenda(args):
    from lib import store_calendar
    conn, fresh = _store_read(args, "calendar")
    result = store_calendar.agenda(conn, start=args.time_from, end=args.time_to,
                                   calendars=args.calendar, text=args.text)
    return dict(result, **fresh)


def _dispatch_store_tasks(args):
    from lib import store_tasks
    conn, fresh = _store_read(args, "tasks")
    result = store_tasks.open_tasks(conn, list_id=None if args.list == "all" else args.list,
                                    include_completed=args.include_completed,
                                    due_before=args.due_before)
    return dict(result, **fresh)


def _dispatch_store_mail_open(args):
    from lib import store, store_gmail
    conn = store.open_store(args.account)
    return store_gmail.open_message(conn, lambda: _gmail_api(args.account),
                                    args.message_id, offline=args.offline)


COMMAND_DISPATCH = {
    "authorize": _dispatch_authorize,
    "auth-status": _dispatch_auth_status,
    "list-accounts": _dispatch_list_accounts,
    # Gmail
    "gmail-search": _dispatch_gmail_search,
    "gmail-read": _dispatch_gmail_read,
    "gmail-draft": _dispatch_gmail_draft,
    "gmail-send": _dispatch_gmail_send,
    "gmail-thread": _dispatch_gmail_thread,
    "gmail-labels": _dispatch_gmail_labels,
    "gmail-download-attachment": _dispatch_gmail_download_attachment,
    "gmail-drafts-list": _dispatch_gmail_drafts_list,
    "gmail-draft-get": _dispatch_gmail_draft_get,
    "gmail-draft-update": _dispatch_gmail_draft_update,
    "gmail-draft-delete": _dispatch_gmail_draft_delete,
    "gmail-draft-send": _dispatch_gmail_draft_send,
    "gmail-modify": _dispatch_gmail_modify,
    "gmail-trash": _dispatch_gmail_trash,
    "gmail-untrash": _dispatch_gmail_untrash,
    "gmail-label-create": _dispatch_gmail_label_create,
    # Calendar
    "calendar-list": _dispatch_calendar_list,
    "calendar-create": _dispatch_calendar_create,
    "calendar-get": _dispatch_calendar_get,
    "calendar-update": _dispatch_calendar_update,
    "calendar-delete": _dispatch_calendar_delete,
    "calendar-calendars": _dispatch_calendar_calendars,
    "calendar-new": _dispatch_calendar_new,
    # Drive
    "drive-search": _dispatch_drive_search,
    "drive-list": _dispatch_drive_list,
    "drive-get": _dispatch_drive_get,
    "drive-download": _dispatch_drive_download,
    "drive-share": _dispatch_drive_share,
    "drive-upload": _dispatch_drive_upload,
    "drive-update-content": _dispatch_drive_update_content,
    "drive-mkdir": _dispatch_drive_mkdir,
    "drive-copy": _dispatch_drive_copy,
    "drive-move": _dispatch_drive_move,
    "drive-rename": _dispatch_drive_rename,
    "drive-trash": _dispatch_drive_trash,
    "drive-comments": _dispatch_drive_comments,
    "drive-comment-reply": _dispatch_drive_comment_reply,
    # Docs
    "docs-get": _dispatch_docs_get,
    "docs-create": _dispatch_docs_create,
    "docs-insert": _dispatch_docs_insert,
    "docs-append": _dispatch_docs_append,
    "docs-replace": _dispatch_docs_replace,
    # Sheets
    "sheets-read": _dispatch_sheets_read,
    "sheets-write": _dispatch_sheets_write,
    "sheets-get": _dispatch_sheets_get,
    "sheets-create": _dispatch_sheets_create,
    "sheets-clear": _dispatch_sheets_clear,
    "sheets-append": _dispatch_sheets_append,
    # YouTube
    "youtube-playlists": _dispatch_youtube_playlists,
    "youtube-playlist-get": _dispatch_youtube_playlist_get,
    "youtube-playlist-items": _dispatch_youtube_playlist_items,
    "youtube-playlist-item-remove": _dispatch_youtube_playlist_item_remove,
    # Tasks
    "tasks-lists": _dispatch_tasks_lists,
    "tasks-list": _dispatch_tasks_list,
    "tasks-create": _dispatch_tasks_create,
    "tasks-complete": _dispatch_tasks_complete,
    "tasks-update": _dispatch_tasks_update,
    "tasks-delete": _dispatch_tasks_delete,
    # Local store
    "store-sync": _dispatch_store_sync,
    "store-status": _dispatch_store_status,
    "store-mail-recent": _dispatch_store_mail_recent,
    "store-mail-find": _dispatch_store_mail_find,
    "store-mail-open": _dispatch_store_mail_open,
    "store-tasks": _dispatch_store_tasks,
    "store-agenda": _dispatch_store_agenda,
}


# ---------------------------------------------------------------------------
# Batch mode
# ---------------------------------------------------------------------------

def _run_batch():
    """Read JSON lines from stdin, execute each, write one JSON result per line."""
    import io
    batch_parser = _build_parser()

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except json.JSONDecodeError as exc:
            print(json.dumps({"status": "error", "error": "Invalid JSON: %s" % str(exc)}, default=str))
            continue

        command = request.get("command")
        if not command:
            print(json.dumps({"status": "error", "error": "Missing 'command' field"}, default=str))
            continue

        raw_args = request.get("args", {})
        if not isinstance(raw_args, dict):
            print(json.dumps({"status": "error", "error": "'args' must be a dict"}, default=str))
            continue

        # Build an argv list from command + args dict
        # Normalize keys: underscores -> hyphens (JSON naturally uses snake_case,
        # but argparse flags use hyphens like --message-id)
        argv = [command]
        for key, value in raw_args.items():
            normalized_key = key.replace("_", "-")
            if isinstance(value, bool):
                if value:
                    argv.append("--%s" % normalized_key)
                else:
                    # Support negation: e.g. "show-completed": false -> --no-show-completed
                    argv.append("--no-%s" % normalized_key)
            elif isinstance(value, list):
                # Repeatable flags, e.g. "attach": ["a.pdf", "b.png"]
                for item in value:
                    argv.append("--%s" % normalized_key)
                    argv.append(str(item))
            else:
                argv.append("--%s" % normalized_key)
                argv.append(str(value))

        try:
            # Capture argparse's stderr so error details go into JSON, not raw stderr
            old_stderr = sys.stderr
            sys.stderr = io.StringIO()
            try:
                parsed = batch_parser.parse_args(argv)
            finally:
                stderr_output = sys.stderr.getvalue()
                sys.stderr = old_stderr

            handler = COMMAND_DISPATCH.get(parsed.command)
            if handler is None:
                print(json.dumps({"status": "error", "error": "Unknown command: %s" % parsed.command}, default=str))
                continue
            result = _run_command(parsed)
            print(json.dumps({"status": "success", "data": result}, default=str))
        except SystemExit:
            # argparse calls sys.exit on error -- extract the useful message
            stderr_text = stderr_output.strip() if stderr_output else ""
            # Pull out just the "error:" line from argparse output
            error_detail = ""
            for err_line in stderr_text.split("\n"):
                if "error:" in err_line:
                    error_detail = err_line.strip()
                    break
            if error_detail:
                msg = "Command '%s': %s" % (command, error_detail)
            else:
                msg = "Invalid arguments for command '%s'" % command
            print(json.dumps({"status": "error", "error": msg}, default=str))
        except Exception as exc:
            print(json.dumps(_error_payload(exc, raw_args.get("account")), default=str))


# ---------------------------------------------------------------------------
# Argparse setup
# ---------------------------------------------------------------------------

def _add_account_arg(parser):
    """Add --account EMAIL as a required argument."""
    parser.add_argument("--account", required=True, help="Google account email")


def _add_attach_arg(parser):
    """Add --attach PATH, repeatable, collected into a list."""
    parser.add_argument("--attach", action="append", default=None, metavar="PATH",
                        help="Local file to attach (repeat for several files)")


def _add_compose_args(parser):
    """Composing options shared by gmail-draft and gmail-send."""
    parser.add_argument("--to", default=None, help="Recipients (comma-separated)")
    parser.add_argument("--subject", default=None,
                        help="Email subject (required unless --reply-to)")
    parser.add_argument("--body", default=None, help="Email body (or use --body-file)")
    parser.add_argument("--body-file", default=None,
                        help="Read the body from a file (.md, .html, .htm, .txt)")
    parser.add_argument("--body-format", default=None, choices=["plain", "html", "markdown"],
                        help="Body format (default: from --body-file extension, else plain)")
    parser.add_argument("--style", default="letter", choices=["letter", "none"],
                        help="Styling for markdown bodies (default: letter)")
    parser.add_argument("--cc", default=None, help="CC recipients (comma-separated)")
    parser.add_argument("--bcc", default=None, help="BCC recipients (comma-separated)")
    parser.add_argument("--from-email", default=None, help="Send-As alias email address")
    parser.add_argument("--signature", action=argparse.BooleanOptionalAction, default=False,
                        help="Append the Gmail signature of the From address")
    parser.add_argument("--reply-to", default=None, metavar="MESSAGE_ID",
                        help="Gmail message ID to reply to (fills thread, subject, recipient)")
    parser.add_argument("--reply-all", action=argparse.BooleanOptionalAction, default=False,
                        help="With --reply-to: Cc the original To and Cc, minus yourself")
    parser.add_argument("--quote", action=argparse.BooleanOptionalAction, default=False,
                        help="With --reply-to: quote the original message")
    parser.add_argument("--thread-id", default=None, help="Gmail thread ID for threading replies")
    parser.add_argument("--in-reply-to", default=None,
                        help="Message-ID header of the message being replied to")
    parser.add_argument("--references", default=None, help="Chain of Message-IDs for threading")
    parser.add_argument("--dry-run", action=argparse.BooleanOptionalAction, default=False,
                        help="Build only: write message.eml and preview.html to --out")
    parser.add_argument("--out", default=None, help="Output directory for --dry-run")
    _add_attach_arg(parser)


def _build_parser():
    """Build and return the full argument parser."""
    parser = argparse.ArgumentParser(
        description="Google Workspace CLI",
        prog="google_cli",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    # -- batch --------------------------------------------------------------
    sub.add_parser("batch", help="Batch mode: read JSON lines from stdin")

    # -- authorize ----------------------------------------------------------
    p = sub.add_parser("authorize", help="Run OAuth authorization flow")
    p.add_argument("--email", required=True, help="Google account email to authorize")
    p.add_argument(
        "--scopes",
        default=None,
        help="Comma-separated service names to authorize "
             "(gmail,calendar,drive,docs,sheets,tasks,slides,forms,youtube,chat,appscript,search). "
             "Defaults to the six services the CLI implements: "
             "gmail,calendar,drive,docs,sheets,tasks.",
    )

    # -- auth-status --------------------------------------------------------
    p = sub.add_parser("auth-status", help="Check authorization status for an account")
    p.add_argument("--email", required=True, help="Google account email to check")

    # -- list-accounts ------------------------------------------------------
    sub.add_parser("list-accounts", help="List authorized accounts")

    # ======================================================================
    # Gmail
    # ======================================================================

    p = sub.add_parser("gmail-search", help="Search Gmail messages")
    _add_account_arg(p)
    p.add_argument("--query", required=True, help="Gmail search query")
    p.add_argument("--max-results", type=int, default=10, help="Max results (default 10)")
    p.add_argument("--page-token", default=None, help="Pagination token from a previous search")

    p = sub.add_parser("gmail-read", help="Read a specific Gmail message")
    _add_account_arg(p)
    p.add_argument("--message-id", required=True, help="Message ID")

    p = sub.add_parser("gmail-draft", help="Create a Gmail draft")
    _add_account_arg(p)
    _add_compose_args(p)

    p = sub.add_parser("gmail-send", help="Send a Gmail message")
    _add_account_arg(p)
    _add_compose_args(p)

    p = sub.add_parser("gmail-thread", help="Get a Gmail thread")
    _add_account_arg(p)
    p.add_argument("--thread-id", required=True, help="Thread ID")

    p = sub.add_parser("gmail-labels", help="List Gmail labels")
    _add_account_arg(p)

    p = sub.add_parser("gmail-download-attachment",
                       help="Download an attachment from a Gmail message to disk")
    _add_account_arg(p)
    p.add_argument("--message-id", required=True, help="Message ID holding the attachment")
    p.add_argument("--output-dir", required=True, help="Local directory to save the attachment into")
    p.add_argument("--attachment-id", default=None, help="Specific attachment ID to download")
    p.add_argument("--filename", default=None, help="Attachment filename to match")

    p = sub.add_parser("gmail-drafts-list", help="List drafts")
    _add_account_arg(p)
    p.add_argument("--query", default=None, help="Gmail search query to filter drafts")
    p.add_argument("--max-results", type=int, default=10, help="Max results (default 10)")

    p = sub.add_parser("gmail-draft-get", help="Get one draft with bodies and attachments")
    _add_account_arg(p)
    p.add_argument("--draft-id", required=True, help="Draft ID")

    p = sub.add_parser("gmail-draft-update",
                       help="Patch a draft; unspecified fields and attachments are kept")
    _add_account_arg(p)
    p.add_argument("--draft-id", required=True, help="Draft ID")
    p.add_argument("--to", default=None, help="New recipients")
    p.add_argument("--subject", default=None, help="New subject")
    p.add_argument("--body", default=None, help="New body (or use --body-file)")
    p.add_argument("--body-file", default=None, help="Read the new body from a file")
    p.add_argument("--body-format", default=None, choices=["plain", "html", "markdown"],
                   help="Body format (default: from --body-file extension, else plain)")
    p.add_argument("--style", default="letter", choices=["letter", "none"],
                   help="Styling for markdown bodies (default: letter)")
    p.add_argument("--cc", default=None, help="New CC recipients")
    p.add_argument("--bcc", default=None, help="New BCC recipients")
    p.add_argument("--from-email", default=None, help="Send-As alias email address")
    p.add_argument("--signature", action=argparse.BooleanOptionalAction, default=False,
                   help="Append the Gmail signature (needs a new body)")
    p.add_argument("--no-attachments", action="store_true",
                   help="Remove the draft's existing attachments")
    _add_attach_arg(p)

    p = sub.add_parser("gmail-draft-delete", help="Permanently delete a draft")
    _add_account_arg(p)
    p.add_argument("--draft-id", required=True, help="Draft ID")

    p = sub.add_parser("gmail-draft-send", help="Send an existing draft")
    _add_account_arg(p)
    p.add_argument("--draft-id", required=True, help="Draft ID")

    p = sub.add_parser("gmail-modify",
                       help="Add/remove labels, archive, star, mark read on messages or threads")
    _add_account_arg(p)
    p.add_argument("--message-id", action="append", default=None,
                   help="Message ID (repeatable)")
    p.add_argument("--thread-id", action="append", default=None, help="Thread ID (repeatable)")
    p.add_argument("--query", default=None, help="Gmail search query selecting messages")
    p.add_argument("--max", type=int, default=None,
                   help="Max messages for --query (required with it, at most 500)")
    p.add_argument("--add", action="append", default=None, help="Label name to add (repeatable)")
    p.add_argument("--remove", action="append", default=None,
                   help="Label name to remove (repeatable)")
    p.add_argument("--archive", action="store_true", help="Remove from Inbox")
    p.add_argument("--star", action="store_true", help="Add a star")
    p.add_argument("--unstar", action="store_true", help="Remove the star")
    p.add_argument("--read", action="store_true", help="Mark as read")
    p.add_argument("--unread", action="store_true", help="Mark as unread")
    p.add_argument("--dry-run", action="store_true", help="Show what would change; change nothing")

    for cmd, helptext in (("gmail-trash", "Move a message or thread to Trash"),
                          ("gmail-untrash", "Restore a message or thread from Trash")):
        p = sub.add_parser(cmd, help=helptext)
        _add_account_arg(p)
        p.add_argument("--message-id", default=None, help="Message ID")
        p.add_argument("--thread-id", default=None, help="Thread ID")

    p = sub.add_parser("gmail-label-create", help="Create a Gmail label (nest with '/')")
    _add_account_arg(p)
    p.add_argument("--name", required=True, help="Label name, e.g. 'Club/Board'")

    # ======================================================================
    # Calendar
    # ======================================================================

    p = sub.add_parser("calendar-list", help="List calendar events")
    _add_account_arg(p)
    p.add_argument("--time-min", default=None, help="Start of time range (ISO 8601)")
    p.add_argument("--time-max", default=None, help="End of time range (ISO 8601)")
    p.add_argument("--max-results", type=int, default=10, help="Max results (default 10)")
    p.add_argument("--calendar-id", default="primary", help="Calendar ID (default: primary)")
    p.add_argument("--query", default=None, help="Free-text search query")

    p = sub.add_parser("calendar-create", help="Create a calendar event")
    _add_account_arg(p)
    p.add_argument("--summary", required=True, help="Event title")
    p.add_argument("--start", required=True, help="Start time (ISO 8601)")
    p.add_argument("--end", required=True, help="End time (ISO 8601)")
    p.add_argument("--description", default=None, help="Event description")
    p.add_argument("--location", default=None, help="Event location")
    p.add_argument("--calendar-id", default="primary", help="Calendar ID (default: primary)")
    p.add_argument("--attendees", default=None, help="Comma-separated attendee emails")
    p.add_argument("--timezone", default=None, help="Timezone string, e.g. America/New_York")

    p = sub.add_parser("calendar-update", help="Update an existing calendar event (partial patch)")
    _add_account_arg(p)
    p.add_argument("--event-id", required=True, help="Event ID to update")
    p.add_argument("--calendar-id", default="primary", help="Calendar ID (default: primary)")
    p.add_argument("--summary", default=None, help="New event title")
    p.add_argument("--start", default=None, help="New start time (ISO 8601)")
    p.add_argument("--end", default=None, help="New end time (ISO 8601)")
    p.add_argument("--description", default=None, help="New event description")
    p.add_argument("--location", default=None, help="New event location")
    p.add_argument("--attendees", default=None, help="Comma-separated attendee emails")
    p.add_argument("--timezone", default=None, help="Timezone string, e.g. America/New_York")

    p = sub.add_parser("calendar-get", help="Get a calendar event")
    _add_account_arg(p)
    p.add_argument("--event-id", required=True, help="Event ID")
    p.add_argument("--calendar-id", default="primary", help="Calendar ID (default: primary)")

    p = sub.add_parser("calendar-delete", help="Delete a calendar event")
    _add_account_arg(p)
    p.add_argument("--event-id", required=True, help="Event ID")
    p.add_argument("--calendar-id", default="primary", help="Calendar ID (default: primary)")

    p = sub.add_parser("calendar-calendars", help="List all calendars")
    _add_account_arg(p)

    p = sub.add_parser("calendar-new", help="Create a new secondary calendar")
    _add_account_arg(p)
    p.add_argument("--summary", required=True, help="Calendar name")
    p.add_argument("--description", default=None, help="Calendar description")
    p.add_argument("--timezone", default="America/New_York",
                   help="Timezone string (default: America/New_York)")

    # ======================================================================
    # Drive
    # ======================================================================

    p = sub.add_parser("drive-search", help="Search Drive files")
    _add_account_arg(p)
    p.add_argument("--query", required=True, help="Search query")
    p.add_argument("--max-results", type=int, default=10, help="Max results (default 10)")

    p = sub.add_parser("drive-list", help="List files in a Drive folder")
    _add_account_arg(p)
    p.add_argument("--folder-id", default=None, help="Folder ID (default: root)")
    p.add_argument("--max-results", type=int, default=20, help="Max results (default 20)")

    p = sub.add_parser("drive-get", help="Get Drive file content")
    _add_account_arg(p)
    p.add_argument("--file-id", required=True, help="File ID")

    p = sub.add_parser("drive-download",
                       help="Download a Drive file (binary) or export a Google-native file to disk")
    _add_account_arg(p)
    p.add_argument("--file-id", required=True, help="File ID")
    p.add_argument("--output-path", default=None, help="Exact local path to write to")
    p.add_argument("--output-dir", default=None, help="Directory to write into using the Drive name")
    p.add_argument("--export-format", default=None,
                   help="Export format for Google-native files: pdf, docx, xlsx, pptx, csv, txt")

    p = sub.add_parser("drive-share", help="Share a Drive file")
    _add_account_arg(p)
    p.add_argument("--file-id", required=True, help="File ID")
    p.add_argument("--email", required=True, help="Email to share with")
    p.add_argument("--role", default="reader", help="Permission role: reader, commenter, writer (default: reader)")

    p = sub.add_parser("drive-upload", help="Upload a local file to Drive")
    _add_account_arg(p)
    p.add_argument("--file", required=True, help="Local file path")
    p.add_argument("--folder-id", default=None, help="Destination folder ID (default: root)")
    p.add_argument("--name", default=None, help="Name in Drive (default: local file name)")
    p.add_argument("--convert", action="store_true",
                   help="Convert docx/xlsx/csv/pptx to a Google Doc/Sheet/Slides")
    p.add_argument("--if-exists", default="error", choices=["error", "skip", "new"],
                   help="When the name already exists in the folder (default: error)")

    p = sub.add_parser("drive-update-content",
                       help="Upload a new revision of an existing file (same ID and link)")
    _add_account_arg(p)
    p.add_argument("--file-id", required=True, help="Drive file ID")
    p.add_argument("--file", required=True, help="Local file path")

    p = sub.add_parser("drive-mkdir", help="Create a folder (returns the existing one if present)")
    _add_account_arg(p)
    p.add_argument("--name", required=True, help="Folder name")
    p.add_argument("--parent-id", default=None, help="Parent folder ID (default: root)")

    p = sub.add_parser("drive-copy", help="Copy a file, or a folder tree with --recursive")
    _add_account_arg(p)
    p.add_argument("--file-id", required=True, help="File or folder ID")
    p.add_argument("--name", default=None, help="Name of the copy")
    p.add_argument("--folder-id", default=None, help="Destination folder ID")
    p.add_argument("--recursive", action="store_true", help="Copy a folder's whole tree")

    p = sub.add_parser("drive-move", help="Move a file or folder into another folder")
    _add_account_arg(p)
    p.add_argument("--file-id", required=True, help="File or folder ID")
    p.add_argument("--folder-id", required=True, help="Destination folder ID")

    p = sub.add_parser("drive-rename", help="Rename a file or folder")
    _add_account_arg(p)
    p.add_argument("--file-id", required=True, help="File or folder ID")
    p.add_argument("--name", required=True, help="New name")

    p = sub.add_parser("drive-trash", help="Move a file to trash, or --restore it")
    _add_account_arg(p)
    p.add_argument("--file-id", required=True, help="File or folder ID")
    p.add_argument("--restore", action="store_true", help="Restore from trash")

    p = sub.add_parser("drive-comments", help="List comments and replies on a file")
    _add_account_arg(p)
    p.add_argument("--file-id", required=True, help="File ID")
    p.add_argument("--include-resolved", action="store_true", help="Include resolved comments")

    p = sub.add_parser("drive-comment-reply", help="Reply to a comment, optionally resolving it")
    _add_account_arg(p)
    p.add_argument("--file-id", required=True, help="File ID")
    p.add_argument("--comment-id", required=True, help="Comment ID")
    p.add_argument("--content", required=True, help="Reply text")
    p.add_argument("--resolve", action="store_true", help="Resolve the comment")

    # ======================================================================
    # Docs
    # ======================================================================

    p = sub.add_parser("docs-get", help="Get a Google Doc's content")
    _add_account_arg(p)
    p.add_argument("--document-id", required=True, help="Document ID")

    p = sub.add_parser("docs-create", help="Create a new Google Doc")
    _add_account_arg(p)
    p.add_argument("--title", required=True, help="Document title")
    p.add_argument("--content", default=None, help="Initial text content")

    p = sub.add_parser("docs-insert", help="Insert text into a Google Doc")
    _add_account_arg(p)
    p.add_argument("--document-id", required=True, help="Document ID")
    p.add_argument("--text", required=True, help="Text to insert")
    p.add_argument("--index", type=int, default=1, help="Position to insert at (default: 1)")

    p = sub.add_parser("docs-append", help="Append text to a Google Doc")
    _add_account_arg(p)
    p.add_argument("--document-id", required=True, help="Document ID")
    p.add_argument("--text", required=True, help="Text to append")

    p = sub.add_parser("docs-replace", help="Find and replace text in a Google Doc")
    _add_account_arg(p)
    p.add_argument("--document-id", required=True, help="Document ID")
    p.add_argument("--find", required=True, help="Text to find")
    p.add_argument("--replace", required=True, help="Replacement text")
    p.add_argument("--match-case", action="store_true", default=False, help="Match case exactly")

    # ======================================================================
    # Sheets
    # ======================================================================

    p = sub.add_parser("sheets-read", help="Read values from a Google Sheet")
    _add_account_arg(p)
    p.add_argument("--spreadsheet-id", required=True, help="Spreadsheet ID")
    p.add_argument("--range", required=True, help="A1 range (e.g. Sheet1!A1:D10)")

    p = sub.add_parser("sheets-write", help="Write values to a Google Sheet")
    _add_account_arg(p)
    p.add_argument("--spreadsheet-id", required=True, help="Spreadsheet ID")
    p.add_argument("--range", required=True, help="A1 range (e.g. Sheet1!A1:D10)")
    p.add_argument("--values", required=True, help="JSON string of 2D array, e.g. '[[\"a\",\"b\"],[\"c\",\"d\"]]'")
    p.add_argument("--value-input-option", default="USER_ENTERED", help="RAW or USER_ENTERED (default: USER_ENTERED)")

    p = sub.add_parser("sheets-get", help="Get spreadsheet metadata")
    _add_account_arg(p)
    p.add_argument("--spreadsheet-id", required=True, help="Spreadsheet ID")

    p = sub.add_parser("sheets-create", help="Create a new spreadsheet")
    _add_account_arg(p)
    p.add_argument("--title", required=True, help="Spreadsheet title")
    p.add_argument("--sheet-names", default=None, help="Comma-separated sheet names")

    p = sub.add_parser("sheets-clear", help="Clear values in a range")
    _add_account_arg(p)
    p.add_argument("--spreadsheet-id", required=True, help="Spreadsheet ID")
    p.add_argument("--range", required=True, help="A1 range to clear")

    p = sub.add_parser("sheets-append", help="Append rows to a sheet")
    _add_account_arg(p)
    p.add_argument("--spreadsheet-id", required=True, help="Spreadsheet ID")
    p.add_argument("--range", required=True, help="A1 range to search for table (e.g. Sheet1!A:D)")
    p.add_argument("--values", required=True, help="JSON string of 2D array to append")
    p.add_argument("--value-input-option", default="USER_ENTERED", help="RAW or USER_ENTERED (default: USER_ENTERED)")

    # ======================================================================
    # YouTube
    # ======================================================================

    p = sub.add_parser("youtube-playlists", help="List YouTube playlists for the account")
    _add_account_arg(p)
    p.add_argument("--max-results", type=int, default=50, help="Max playlists to return (default 50)")

    p = sub.add_parser("youtube-playlist-get", help="Get metadata for a YouTube playlist")
    _add_account_arg(p)
    p.add_argument("--playlist-id", required=True, help="YouTube playlist ID")

    p = sub.add_parser("youtube-playlist-items", help="Get all items from a YouTube playlist")
    _add_account_arg(p)
    p.add_argument("--playlist-id", required=True, help="YouTube playlist ID")
    p.add_argument("--max-results", type=int, default=0,
                   help="Max items to return (default 0 = all items)")

    p = sub.add_parser("youtube-playlist-item-remove",
                       help="Remove a video from an OWNED YouTube playlist (needs youtube.force-ssl scope)")
    _add_account_arg(p)
    p.add_argument("--playlist-id", required=True, help="YouTube playlist ID (must be owned by the account)")
    p.add_argument("--video-id", required=True, help="Video ID to remove from the playlist")

    # ======================================================================
    # Tasks
    # ======================================================================

    p = sub.add_parser("tasks-lists", help="List all task lists")
    _add_account_arg(p)

    p = sub.add_parser("tasks-list", help="List tasks in a task list")
    _add_account_arg(p)
    p.add_argument("--tasklist-id", default="@default", help="Task list ID (default: @default)")
    p.add_argument("--max-results", type=int, default=100, help="Max results (default 100)")
    p.add_argument("--show-completed", action="store_true", default=True, help="Include completed tasks (default: true)")
    p.add_argument("--no-show-completed", dest="show_completed", action="store_false", help="Exclude completed tasks")
    p.add_argument("--show-hidden", action="store_true", default=False, help="Include hidden tasks")

    p = sub.add_parser("tasks-create", help="Create a new task")
    _add_account_arg(p)
    p.add_argument("--title", required=True, help="Task title")
    p.add_argument("--notes", default=None, help="Task notes/description")
    p.add_argument("--due", default=None, help="Due date (RFC 3339, e.g. 2026-03-01T00:00:00Z)")
    p.add_argument("--tasklist-id", default="@default", help="Task list ID (default: @default)")
    p.add_argument("--parent", default=None, help="Parent task ID for creating subtasks")

    p = sub.add_parser("tasks-complete", help="Mark a task as completed")
    _add_account_arg(p)
    p.add_argument("--task-id", required=True, help="Task ID")
    p.add_argument("--tasklist-id", default="@default", help="Task list ID (default: @default)")

    p = sub.add_parser("tasks-update", help="Update an existing task")
    _add_account_arg(p)
    p.add_argument("--task-id", required=True, help="Task ID")
    p.add_argument("--title", default=None, help="New title")
    p.add_argument("--notes", default=None, help="New notes")
    p.add_argument("--status", default=None, help="New status (needsAction or completed)")
    p.add_argument("--due", default=None, help="New due date (RFC 3339)")
    p.add_argument("--tasklist-id", default="@default", help="Task list ID (default: @default)")

    p = sub.add_parser("tasks-delete", help="Delete a task")
    _add_account_arg(p)
    p.add_argument("--task-id", required=True, help="Task ID")
    p.add_argument("--tasklist-id", default="@default", help="Task list ID (default: @default)")

    # ======================================================================
    # Local store (read copy of Gmail / Calendar / Tasks, synced on read)
    # ======================================================================

    def add_read_freshness(p):
        p.add_argument("--max-age", type=int, default=60,
                       help="Sync first if the store is older than this many seconds (default 60)")
        p.add_argument("--offline", action="store_true",
                       help="Do not sync; read what is stored (results carry synced_at)")

    p = sub.add_parser("store-sync", help="Sync the local store (create it with --backfill)")
    _add_account_arg(p)
    p.add_argument("--service", choices=["gmail", "calendar", "tasks", "all"], default="all")
    p.add_argument("--backfill", action="store_true",
                   help="Create the store if needed and continue the 12-month mail backfill")
    p.add_argument("--rebuild", action="store_true",
                   help="Delete the service's rows and cursor, then backfill again")

    p = sub.add_parser("store-status", help="Local store state per service (no API calls)")
    _add_account_arg(p)

    p = sub.add_parser("store-mail-recent", help="Recent mail from the local store")
    _add_account_arg(p)
    add_read_freshness(p)
    p.add_argument("--since", default=None, help="30m, 12h, 2d, 1w or an ISO date")
    p.add_argument("--label", default=None, help="Label name or id, e.g. INBOX")
    p.add_argument("--unread", action="store_true", help="Only unread mail")
    p.add_argument("--after-seq", type=int, default=None,
                   help="Only messages stored after this seq (oldest first); see max_seq")
    p.add_argument("--max", type=int, default=50)

    p = sub.add_parser("store-mail-find", help="Full-text search of the local store")
    _add_account_arg(p)
    add_read_freshness(p)
    p.add_argument("--text", required=True, help="Words to find (all must match)")
    p.add_argument("--from", dest="sender", default=None, help="Sender contains this text")
    p.add_argument("--label", default=None, help="Label name or id")
    p.add_argument("--after", default=None, help="30m, 12h, 2d, 1w or an ISO date")
    p.add_argument("--before", default=None, help="30m, 12h, 2d, 1w or an ISO date")
    p.add_argument("--max", type=int, default=50)

    p = sub.add_parser("store-agenda", help="Calendar events from the local store, recurring ones expanded")
    _add_account_arg(p)
    add_read_freshness(p)
    p.add_argument("--from", dest="time_from", default=None,
                   help="ISO date/datetime (default: today 00:00 local)")
    p.add_argument("--to", dest="time_to", default=None,
                   help="ISO date (inclusive) or datetime (default: from + 7 days)")
    p.add_argument("--calendar", default="selected",
                   help="Calendar id, 'selected' (shown in Google Calendar, default) or 'all'")
    p.add_argument("--text", default=None, help="Only events whose title/description/location contain this")

    p = sub.add_parser("store-tasks", help="Tasks from the local store, due date first")
    _add_account_arg(p)
    add_read_freshness(p)
    p.add_argument("--list", default="all", help="Task list id, or all (default)")
    p.add_argument("--include-completed", action="store_true")
    p.add_argument("--due-before", default=None, help="ISO date; tasks without a due date never match")

    p = sub.add_parser("store-mail-open", help="Read a message; body cached after the first open")
    _add_account_arg(p)
    p.add_argument("--message-id", required=True)
    p.add_argument("--offline", action="store_true", help="Only serve a cached body")

    return parser


BROWSER_FALLBACK = (
    "OAuth for %s is unusable until the user runs: authorize --email %s (it opens a "
    "browser; ask the user). Meanwhile READS can go through the user's logged-in Chrome "
    "via the smart-crawler skill: scripts/mailbox.py gmail-unread | gmail-inbox | "
    "calendar | tasks --account %s (recipes: references/mailbox-recipes.md). The "
    "account must be signed into that Chrome profile. "
    "Drafts, sends, labels and Drive/Docs/Sheets writes have no browser path yet."
)


def _error_payload(exc, account):
    """The JSON error for a failed command; auth failures point at the browser path."""
    from lib.auth import needs_reauth

    payload = {"status": "error", "error": str(exc)}
    if needs_reauth(exc):
        payload["browser_fallback"] = BROWSER_FALLBACK % (account, account, account)
    return payload


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

def main():
    # Windows UTF-8 fix
    if sys.platform == "win32":
        import codecs
        sys.stdout = codecs.getwriter("utf-8")(sys.stdout.buffer)
        sys.stderr = codecs.getwriter("utf-8")(sys.stderr.buffer)

    parser = _build_parser()
    args = parser.parse_args()

    # Batch mode
    if args.command == "batch":
        _run_batch()
        return

    # Single command
    handler = COMMAND_DISPATCH.get(args.command)
    if handler is None:
        print(json.dumps({"status": "error", "error": "Unknown command: %s" % args.command}, default=str))
        sys.exit(1)

    try:
        result = _run_command(args)
        print(json.dumps({"status": "success", "data": result}, default=str))
    except Exception as exc:
        print(json.dumps(_error_payload(exc, getattr(args, "account", None) or getattr(args, "email", None)), default=str))
        sys.exit(1)


if __name__ == "__main__":
    main()
