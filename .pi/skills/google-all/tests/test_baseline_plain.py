"""Pins the plain-text message structure that existing callers (pi, scripts) rely on."""
from tools.gmail import compose_message

from fakes import fake_gmail


def _build(**kw):
    msg, html, images, tid = compose_message(fake_gmail(threads={"T1"}), **kw)
    return msg, tid


def test_plain_body_is_single_text_plain_part():
    msg, tid = _build(subject="Hi", body="Hello\n\nBye", to="a@b.com")
    assert msg.get_content_type() == "text/plain"
    assert not msg.is_multipart()
    assert msg.get_content().replace("\r\n", "\n").strip() == "Hello\n\nBye"
    assert msg["To"] == "a@b.com"
    assert tid is None


def test_reply_header_adds_re_prefix_and_threading_headers():
    msg, tid = _build(subject="Minutes", body="x", in_reply_to="<m1@x>",
                      references="<m0@x> <m1@x>", thread_id="T1")
    assert msg["Subject"] == "Re: Minutes"
    assert msg["In-Reply-To"] == "<m1@x>"
    assert msg["References"] == "<m0@x> <m1@x>"
    assert tid == "T1"


def test_attachment_makes_mixed_with_text_first(tmp_path):
    pdf = tmp_path / "doc.pdf"
    pdf.write_bytes(b"%PDF-1.4 test")
    msg, _ = _build(subject="S", body="see attached", attachments=[str(pdf)])
    assert msg.get_content_type() == "multipart/mixed"
    parts = list(msg.iter_parts())
    assert parts[0].get_content_type() == "text/plain"
    atts = list(msg.iter_attachments())
    assert [a.get_filename() for a in atts] == ["doc.pdf"]
    assert atts[0].get_content_type() == "application/pdf"
    assert atts[0].get_content() == b"%PDF-1.4 test"


def test_non_ascii_subject_and_body_round_trip():
    msg, _ = _build(subject="Statistics - Café body="Olá, São Paulo")
    assert msg["Subject"] == "Statistics - Café
    assert "Olá, São Paulo" in msg.get_content()
