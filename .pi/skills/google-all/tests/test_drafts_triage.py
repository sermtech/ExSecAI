"""Option B (draft lifecycle) and D (triage) acceptance criteria, offline."""
import base64
from unittest.mock import MagicMock

import pytest
from googleapiclient.errors import HttpError

from lib import compose
from tools.gmail import (create_label, delete_draft, list_drafts, modify_messages,
                         trash, update_draft)

from fakes import fake_gmail, headers_payload, parse_raw


def _http_error(status):
    return HttpError(resp=MagicMock(status=status), content=b"{}")


def _existing_draft_raw():
    msg = compose.build_message(
        "Re: Minutes", "old body", to="alex@x.com", in_reply_to="<orig@x>",
        references="<orig@x>", from_email="Me <me@example.com>",
        attachments=[{"filename": "minutes.pdf", "data": b"%PDF-1", "ctype": "application/pdf"}])
    return base64.urlsafe_b64encode(msg.as_bytes()).decode()


def _svc_with_draft():
    svc = fake_gmail()
    drafts = svc.users.return_value.drafts.return_value
    drafts.get.return_value.execute.return_value = {
        "id": "D1", "message": {"id": "M1", "threadId": "T7", "raw": _existing_draft_raw()}}
    drafts.update.return_value.execute.return_value = {
        "id": "D1", "message": {"id": "M2", "threadId": "T7"}}
    return svc, drafts


# --- B1: body-only update keeps headers, thread, attachment ----------------------

def test_update_body_only_keeps_everything_else(tmp_path):
    svc, drafts = _svc_with_draft()
    f = tmp_path / "new.md"
    f.write_text("New **body**", encoding="utf-8")
    res = update_draft(svc, "D1", body_file=str(f))
    body = drafts.update.call_args.kwargs["body"]
    assert body["id"] == "D1" and body["message"]["threadId"] == "T7"
    msg = parse_raw(body["message"]["raw"])
    assert msg["To"] == "alex@x.com"
    assert msg["Subject"] == "Re: Minutes"
    assert msg["In-Reply-To"] == "<orig@x>"
    assert msg["From"] == "Me <me@example.com>"
    assert [a.get_filename() for a in msg.iter_attachments()] == ["minutes.pdf"]
    assert list(msg.iter_attachments())[0].get_content() == b"%PDF-1"
    html = [p for p in msg.walk() if p.get_content_type() == "text/html"][0].get_content()
    assert "<strong" in html
    assert res["attachments"] == ["minutes.pdf"] and res["threadId"] == "T7"


def test_update_header_only_keeps_body_and_attachment():
    svc, drafts = _svc_with_draft()
    update_draft(svc, "D1", subject="Re: Minutes (signed)")
    msg = parse_raw(drafts.update.call_args.kwargs["body"]["message"]["raw"])
    assert msg["Subject"] == "Re: Minutes (signed)"
    assert "old body" in msg.get_body(preferencelist=("plain",)).get_content()
    assert [a.get_filename() for a in msg.iter_attachments()] == ["minutes.pdf"]


def test_update_attach_replaces_and_no_attachments_removes(tmp_path):
    svc, drafts = _svc_with_draft()
    new = tmp_path / "v2.pdf"
    new.write_bytes(b"%PDF-2")
    update_draft(svc, "D1", attachments=[str(new)])
    msg = parse_raw(drafts.update.call_args.kwargs["body"]["message"]["raw"])
    assert [a.get_filename() for a in msg.iter_attachments()] == ["v2.pdf"]

    svc, drafts = _svc_with_draft()
    update_draft(svc, "D1", no_attachments=True)
    msg = parse_raw(drafts.update.call_args.kwargs["body"]["message"]["raw"])
    assert list(msg.iter_attachments()) == []


def test_update_signature_without_body_is_error():
    svc, _ = _svc_with_draft()
    with pytest.raises(ValueError, match="needs a new body"):
        update_draft(svc, "D1", signature=True)


# --- B2: list with query ---------------------------------------------------------

def test_list_drafts_passes_query_and_shapes_rows():
    svc = fake_gmail()
    drafts = svc.users.return_value.drafts.return_value
    drafts.list.return_value.execute.return_value = {"drafts": [{"id": "D1"}]}
    drafts.get.return_value.execute.return_value = {"id": "D1", "message": {
        "id": "M1", "threadId": "T1", "snippet": "hi",
        "payload": headers_payload({"To": "x@y.com", "Subject": "S", "Date": "d"})}}
    res = list_drafts(svc, query="to:x@y.com", max_results=5)
    assert drafts.list.call_args.kwargs == {"userId": "me", "maxResults": 5, "q": "to:x@y.com"}
    assert res["count"] == 1
    assert res["drafts"][0]["to"] == "x@y.com" and res["drafts"][0]["draftId"] == "D1"


# --- B3: unknown draft id names the id -------------------------------------------

def test_unknown_draft_id_is_named():
    svc = fake_gmail()
    drafts = svc.users.return_value.drafts.return_value
    drafts.delete.return_value.execute.side_effect = _http_error(404)
    with pytest.raises(ValueError, match="Draft not found: DX"):
        delete_draft(svc, "DX")
    drafts.get.return_value.execute.side_effect = _http_error(404)
    with pytest.raises(ValueError, match="Draft not found: DX"):
        update_draft(svc, "DX", subject="x")


# --- D: triage ------------------------------------------------------------------

LABELS = {"labels": [{"id": "INBOX", "name": "INBOX"}, {"id": "STARRED", "name": "STARRED"},
                     {"id": "UNREAD", "name": "UNREAD"},
                     {"id": "Label_7", "name": "Club/Board"}]}


def _triage_svc():
    svc = fake_gmail()
    users = svc.users.return_value
    users.labels.return_value.list.return_value.execute.return_value = LABELS
    return svc, users


def test_archive_removes_inbox_via_batch_modify():
    svc, users = _triage_svc()
    res = modify_messages(svc, message_ids=["M1", "M2"], archive=True)
    body = users.messages.return_value.batchModify.call_args.kwargs["body"]
    assert body == {"ids": ["M1", "M2"], "addLabelIds": [], "removeLabelIds": ["INBOX"]}
    assert res["modified"] == 2


def test_add_existing_label_by_name_case_insensitive():
    svc, users = _triage_svc()
    modify_messages(svc, thread_ids=["T1"], add=["club/board"], star=True)
    body = users.threads.return_value.modify.call_args.kwargs["body"]
    assert body == {"addLabelIds": ["Label_7", "STARRED"], "removeLabelIds": []}


def test_unknown_label_fails_with_no_change():
    svc, users = _triage_svc()
    with pytest.raises(ValueError, match="Unknown label"):
        modify_messages(svc, message_ids=["M1"], add=["Nope"])
    users.messages.return_value.batchModify.assert_not_called()


def test_query_dry_run_changes_nothing_and_respects_max():
    svc, users = _triage_svc()
    users.messages.return_value.list.return_value.execute.return_value = {
        "messages": [{"id": "M%d" % i, "threadId": "T"} for i in range(3)]}
    meta = MagicMock()
    meta.execute.return_value = {"payload": headers_payload({"Subject": "s"}), "snippet": ""}
    users.messages.return_value.get.side_effect = None
    users.messages.return_value.get.return_value = meta
    res = modify_messages(svc, query="from:news", max_results=5, archive=True, dry_run=True)
    assert res["dry_run"] and res["matched"] == 3
    assert users.messages.return_value.list.call_args.kwargs["maxResults"] == 5
    users.messages.return_value.batchModify.assert_not_called()


def test_query_requires_max_and_one_target():
    svc, _ = _triage_svc()
    with pytest.raises(ValueError, match="needs --max"):
        modify_messages(svc, query="x", archive=True)
    with pytest.raises(ValueError, match="exactly one"):
        modify_messages(svc, message_ids=["M1"], thread_ids=["T1"], archive=True)


def test_add_and_remove_same_label_is_error():
    svc, _ = _triage_svc()
    with pytest.raises(ValueError, match="both added and removed"):
        modify_messages(svc, message_ids=["M1"], star=True, unstar=True)


def test_trash_and_untrash_call_right_endpoint():
    svc, users = _triage_svc()
    trash(svc, message_id="M1")
    users.messages.return_value.trash.assert_called_once_with(userId="me", id="M1")
    trash(svc, thread_id="T1", restore=True)
    users.threads.return_value.untrash.assert_called_once_with(userId="me", id="T1")


def test_label_create_rejects_existing():
    svc, users = _triage_svc()
    with pytest.raises(ValueError, match="already exists"):
        create_label(svc, "club/board")
    users.labels.return_value.create.assert_not_called()
