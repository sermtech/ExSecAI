"""Option A acceptance criteria (offline part)."""
import os

import pytest

from lib import compose
from tools.gmail import compose_message, create_draft, send_message

from fakes import fake_gmail, headers_payload, parse_raw

PNG = (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06"
       b"\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\rIDATx\x9cc\xf8\x0f\x00\x00\x01\x01"
       b"\x00\x05\x18\xd8N\x00\x00\x00\x00IEND\xaeB`\x82")


def _parts(msg):
    return {p.get_content_type(): p for p in msg.walk()}


# --- criterion 1: markdown -> alternative, text == source, inlined CSS ---------

def test_markdown_file_gives_alternative_with_source_as_text(tmp_path):
    src = "# Title\n\nHello **world**.\n\n- one\n- two\n\nSincerely,\nOwner\n"
    f = tmp_path / "note.md"
    f.write_text(src, encoding="utf-8")
    msg, html, _, _ = compose_message(fake_gmail(), subject="S", body_file=str(f))
    assert msg.get_content_type() == "multipart/alternative"
    parts = _parts(msg)
    assert parts["text/plain"].get_content().replace("\r\n", "\n") == src
    sent_html = parts["text/html"].get_content()
    assert "<style" not in sent_html
    assert 'style="' in sent_html
    assert "<strong" in sent_html and "<li" in sent_html
    # single newline in an email sign-off must survive as a line break
    assert "Sincerely,<br" in sent_html


def test_markdown_table_renders():
    text, html, _ = compose.render("| a | b |\n|---|---|\n| 1 | 2 |\n", "markdown")
    assert "<table" in html and "<td" in html


def test_unknown_extension_requires_format(tmp_path):
    f = tmp_path / "note.rst"
    f.write_text("x", encoding="utf-8")
    with pytest.raises(ValueError, match="infer"):
        compose.load_body(body_file=str(f))


# --- criterion 2: html -> text keeps paragraphs and list items ---------------

def test_html_body_text_part_keeps_structure():
    html = ("<p>First paragraph.</p><p>Second <a href=\"https://x.org\">link</a>.</p>"
            "<ul><li>alpha</li><li>beta</li></ul>")
    msg, _, _, _ = compose_message(fake_gmail(), subject="S", body=html, body_format="html")
    text = _parts(msg)["text/plain"].get_content().replace("\r\n", "\n")
    assert "First paragraph.\n\nSecond link (https://x.org)." in text
    assert "- alpha\n- beta" in text


# --- criterion 3: signature ----------------------------------------------------

def test_signature_appended_with_gmail_marker():
    svc = fake_gmail(send_as=[{"sendAsEmail": "me@example.com", "isDefault": True,
                               "signature": "<b>Owner</b><br>ACME"}])
    msg, html, _, _ = compose_message(svc, subject="S", body="Hi **there**",
                                      body_format="markdown", signature=True)
    assert 'data-smartmail="gmail_signature"' in html
    assert "<b>Owner</b>" in html
    text = _parts(msg)["text/plain"].get_content()
    assert "Owner" in text and "ACME" in text


def test_empty_signature_fails_before_any_write():
    svc = fake_gmail()
    with pytest.raises(ValueError, match="No Gmail signature"):
        create_draft(svc, subject="S", body="x", signature=True)
    svc.users.return_value.drafts.return_value.create.assert_not_called()


def test_from_email_must_be_alias():
    with pytest.raises(ValueError, match="not a Send-As alias"):
        compose_message(fake_gmail(), subject="S", body="x", from_email="other@x.com")


# --- criterion 4: reply derivation ---------------------------------------------

ORIGINAL = {
    "id": "M1", "threadId": "T9",
    "payload": headers_payload({
        "Subject": "Board minutes", "From": "Alex <alex@x.com>",
        "To": "me@example.com, Bob <bob@x.com>", "Cc": "carol@x.com",
        "Message-ID": "<orig@x>", "References": "<older@x>",
        "Date": "Tue, 16 Sep 2026 10:00:00 -0400"}, text="Please sign.\nThanks"),
}


def test_reply_to_fills_thread_subject_recipient():
    svc = fake_gmail(messages={"M1": ORIGINAL})
    msg, _, _, tid = compose_message(svc, body="Signed.", reply_to="M1")
    assert tid == "T9"
    assert msg["Subject"] == "Re: Board minutes"
    assert msg["To"] == "Alex <alex@x.com>"
    assert msg["In-Reply-To"] == "<orig@x>"
    assert msg["References"] == "<older@x> <orig@x>"
    assert msg["Cc"] is None


def test_reply_all_excludes_self_and_primary_recipient():
    svc = fake_gmail(messages={"M1": ORIGINAL})
    msg, _, _, _ = compose_message(svc, body="Signed.", reply_to="M1", reply_all=True)
    assert "me@example.com" not in msg["Cc"]
    assert "bob@x.com" in msg["Cc"] and "carol@x.com" in msg["Cc"]
    assert "alex@x.com" not in msg["Cc"]


def test_reply_to_own_message_goes_to_original_recipients():
    mine = {"id": "M2", "threadId": "T9", "payload": headers_payload({
        "Subject": "Re: Board minutes", "From": "Me <me@example.com>",
        "To": "alex@x.com", "Message-ID": "<mine@x>", "Date": "x"}, text="hi")}
    svc = fake_gmail(messages={"M2": mine})
    msg, _, _, _ = compose_message(svc, body="Following up.", reply_to="M2")
    assert msg["To"] == "alex@x.com"
    assert msg["Subject"] == "Re: Board minutes"


def test_quote_appends_attribution_and_quoted_lines():
    svc = fake_gmail(messages={"M1": ORIGINAL})
    msg, html, _, _ = compose_message(svc, body="Signed.", body_format="markdown",
                                      reply_to="M1", quote=True)
    text = _parts(msg)["text/plain"].get_content().replace("\r\n", "\n")
    assert "wrote:\n> Please sign.\n> Thanks" in text
    assert 'class="gmail_quote"' in html


def test_reply_to_conflicts_with_manual_threading():
    with pytest.raises(ValueError, match="drop --thread-id"):
        compose_message(fake_gmail(), body="x", reply_to="M1", thread_id="T1")


def test_reply_all_needs_reply_to():
    with pytest.raises(ValueError, match="need --reply-to"):
        compose_message(fake_gmail(), subject="S", body="x", reply_all=True)


def test_bad_reply_to_id_is_an_error():
    with pytest.raises(RuntimeError, match="404"):
        compose_message(fake_gmail(), body="x", reply_to="FROM-WEB-URL")


def test_bad_thread_id_fails_before_creating_draft():
    svc = fake_gmail(threads={"T1"})
    with pytest.raises(RuntimeError, match="404"):
        create_draft(svc, subject="S", body="x", thread_id="FMfcgzQ-web-url-token")
    svc.users.return_value.drafts.return_value.create.assert_not_called()


# --- criterion 5: inline image structure ----------------------------------------

def test_local_image_becomes_related_cid_part(tmp_path):
    (tmp_path / "logo.png").write_bytes(PNG)
    f = tmp_path / "note.md"
    f.write_text("See ![logo](logo.png) here.", encoding="utf-8")
    pdf = tmp_path / "a.pdf"
    pdf.write_bytes(b"%PDF")
    msg, html, images, _ = compose_message(fake_gmail(), subject="S", body_file=str(f),
                                           attachments=[str(pdf)])
    assert len(images) == 1
    types = [p.get_content_type() for p in msg.walk()]
    assert types[:5] == ["multipart/mixed", "multipart/alternative", "text/plain",
                         "multipart/related", "text/html"]
    img = [p for p in msg.walk() if p.get_content_type() == "image/png"][0]
    assert img["Content-ID"] == images[0]["cid"]
    assert ("cid:%s" % images[0]["cid"][1:-1]) in html
    assert [a.get_filename() for a in msg.iter_attachments()] == ["a.pdf"]


def test_missing_local_image_fails(tmp_path):
    f = tmp_path / "note.md"
    f.write_text("![x](nope.png)", encoding="utf-8")
    with pytest.raises(FileNotFoundError, match="nope.png"):
        compose_message(fake_gmail(), subject="S", body_file=str(f))


def test_remote_image_left_alone():
    _, html, images = compose.render("![x](https://example.com/a.png)", "markdown")
    assert images == [] and "https://example.com/a.png" in html


# --- criterion 6: size guard ---------------------------------------------------

def test_oversize_html_fails_before_any_write():
    svc = fake_gmail()
    big = "<p>%s</p>" % ("x" * (compose.HTML_SIZE_LIMIT_BYTES + 10))
    with pytest.raises(ValueError, match="over the"):
        create_draft(svc, subject="S", body=big, body_format="html")
    svc.users.return_value.drafts.return_value.create.assert_not_called()


# --- criterion 7: dry run --------------------------------------------------------

def test_dry_run_writes_files_and_creates_nothing(tmp_path):
    (tmp_path / "logo.png").write_bytes(PNG)
    f = tmp_path / "note.md"
    f.write_text("Hi ![l](logo.png)", encoding="utf-8")
    out = tmp_path / "out"
    svc = fake_gmail()
    res = create_draft(svc, subject="S", body_file=str(f), dry_run=True, out_dir=str(out))
    assert os.path.isfile(res["eml_path"]) and os.path.isfile(res["preview_path"])
    preview = open(res["preview_path"], encoding="utf-8").read()
    assert "file:///" in preview and "cid:" not in preview
    svc.users.return_value.drafts.return_value.create.assert_not_called()


def test_dry_run_needs_out():
    with pytest.raises(ValueError, match="--out"):
        create_draft(fake_gmail(), subject="S", body="x", dry_run=True)


# --- misc ----------------------------------------------------------------------

def test_body_and_body_file_together_is_error(tmp_path):
    f = tmp_path / "a.txt"
    f.write_text("x", encoding="utf-8")
    with pytest.raises(ValueError, match="exactly one"):
        compose_message(fake_gmail(), subject="S", body="x", body_file=str(f))


def test_send_requires_recipient():
    with pytest.raises(ValueError, match="needs a recipient"):
        send_message(fake_gmail(), subject="S", body="x")


def test_draft_create_passes_thread_and_returns_ids():
    svc = fake_gmail(threads={"T1"})
    create = svc.users.return_value.drafts.return_value.create
    create.return_value.execute.return_value = {
        "id": "D1", "message": {"id": "M5", "threadId": "T1"}}
    res = create_draft(svc, subject="S", body="x", thread_id="T1")
    assert res == {"draftId": "D1", "messageId": "M5", "threadId": "T1"}
    body = create.call_args.kwargs["body"]
    assert body["message"]["threadId"] == "T1"
    assert parse_raw(body["message"]["raw"])["Subject"] == "S"
