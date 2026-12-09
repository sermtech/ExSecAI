"""
Gmail tool functions for the google-all skill.

Plain synchronous wrappers around the Gmail API (googleapiclient).
Each function takes a Gmail API service object as the first parameter.
"""

import base64
import email
import email.policy
import logging
import os
from html.parser import HTMLParser
from email.utils import formataddr, getaddresses, parseaddr

from googleapiclient.errors import HttpError

from lib import compose
from lib.gapi import batch_execute

logger = logging.getLogger(__name__)

GMAIL_METADATA_HEADERS = ["Subject", "From", "To", "Cc", "Message-ID", "Date"]
HTML_BODY_TRUNCATE_LIMIT = 20000


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------

class _HTMLTextExtractor(HTMLParser):
    """Extract readable text from HTML using stdlib."""

    def __init__(self):
        super().__init__()
        self._text = []
        self._skip = False

    def handle_starttag(self, tag, attrs):
        self._skip = tag in ("script", "style")

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self._skip = False

    def handle_data(self, data):
        if not self._skip:
            self._text.append(data)

    def get_text(self):
        return " ".join("".join(self._text).split())


def _html_to_text(html):
    """Convert HTML to readable plain text."""
    parser = _HTMLTextExtractor()
    parser.feed(html)
    return parser.get_text()


def _extract_message_bodies(payload):
    """
    Extract both plain text and HTML bodies from a Gmail message payload.

    Args:
        payload: The message payload dict from the Gmail API.

    Returns:
        dict with 'text' and 'html' keys.
    """
    text_body = ""
    html_body = ""
    parts = [payload] if "parts" not in payload else payload.get("parts", [])

    part_queue = list(parts)
    while part_queue:
        part = part_queue.pop(0)
        mime_type = part.get("mimeType", "")
        body_data = part.get("body", {}).get("data")

        if body_data:
            decoded_data = base64.urlsafe_b64decode(body_data).decode(
                "utf-8", errors="ignore"
            )
            if mime_type == "text/plain" and not text_body:
                text_body = decoded_data
            elif mime_type == "text/html" and not html_body:
                html_body = decoded_data

        if mime_type.startswith("multipart/") and "parts" in part:
            part_queue.extend(part.get("parts", []))

    # Check the main payload if it has body data directly
    if payload.get("body", {}).get("data"):
        decoded_data = base64.urlsafe_b64decode(payload["body"]["data"]).decode(
            "utf-8", errors="ignore"
        )
        mime_type = payload.get("mimeType", "")
        if mime_type == "text/plain" and not text_body:
            text_body = decoded_data
        elif mime_type == "text/html" and not html_body:
            html_body = decoded_data

    return {"text": text_body, "html": html_body}


def _format_body_content(text_body, html_body):
    """
    Format message body content with HTML fallback and truncation.
    Detects useless text/plain fallbacks.
    """
    text_stripped = text_body.strip()
    html_stripped = html_body.strip()

    use_html = html_stripped and (
        not text_stripped
        or "<!--" in text_stripped
        or "<html" in text_stripped.lower()
        or "<body" in text_stripped.lower()
        or len(html_stripped) > len(text_stripped) * 50
    )

    if use_html:
        content = _html_to_text(html_stripped)
        if len(content) > HTML_BODY_TRUNCATE_LIMIT:
            content = content[:HTML_BODY_TRUNCATE_LIMIT] + "\n\n[Content truncated...]"
        return content
    elif text_stripped:
        return text_body
    else:
        return "[No readable content found]"


def _extract_attachments(payload):
    """
    Extract attachment metadata from a Gmail message payload.

    Returns:
        List of dicts with filename, mimeType, size, and attachmentId.
    """
    attachments = []

    def search_parts(part):
        if part.get("filename") and part.get("body", {}).get("attachmentId"):
            attachments.append({
                "filename": part["filename"],
                "mimeType": part.get("mimeType", "application/octet-stream"),
                "size": part.get("body", {}).get("size", 0),
                "attachmentId": part["body"]["attachmentId"],
            })
        if "parts" in part:
            for subpart in part["parts"]:
                search_parts(subpart)

    search_parts(payload)
    return attachments


def _extract_headers(payload, header_names):
    """
    Extract specified headers from a Gmail message payload.

    Returns:
        Dict mapping header names to their values.
    """
    headers = {}
    target_headers = {name.lower(): name for name in header_names}
    for header in payload.get("headers", []):
        header_name_lower = header["name"].lower()
        if header_name_lower in target_headers:
            headers[target_headers[header_name_lower]] = header["value"]
    return headers


def _send_as_aliases(service):
    """Return the account's Send-As aliases (includes the primary address)."""
    response = service.users().settings().sendAs().list(userId="me").execute()
    return response.get("sendAs", [])


def _pick_alias(aliases, from_email):
    """Return the alias matching from_email, or the default alias when None."""
    if from_email:
        wanted = parseaddr(from_email)[1].lower()
        for alias in aliases:
            if alias.get("sendAsEmail", "").lower() == wanted:
                return alias
        raise ValueError(
            "%s is not a Send-As alias of this account. Aliases: %s"
            % (from_email, ", ".join(a.get("sendAsEmail", "") for a in aliases)))
    for alias in aliases:
        if alias.get("isDefault"):
            return alias
    raise RuntimeError("Gmail returned no default Send-As alias.")


REPLY_HEADERS = ["Subject", "From", "To", "Cc", "Reply-To", "Message-ID",
                 "References", "Date"]


def _reply_context(service, message_id, self_addresses, reply_all, want_quote):
    """Derive threading, subject, recipients and quote from the message replied to."""
    params = {"userId": "me", "id": message_id}
    if want_quote:
        params["format"] = "full"
    else:
        params["format"] = "metadata"
        params["metadataHeaders"] = REPLY_HEADERS
    original = service.users().messages().get(**params).execute()
    payload = original.get("payload", {})
    headers = _extract_headers(payload, REPLY_HEADERS)

    rfc_id = headers.get("Message-ID")
    if not rfc_id:
        raise ValueError("Message %s has no Message-ID header; cannot thread a reply."
                         % message_id)
    references = ("%s %s" % (headers.get("References", ""), rfc_id)).strip()

    sender = headers.get("From", "")
    if parseaddr(sender)[1].lower() in self_addresses:
        # Replying to my own message: answer the people I wrote to.
        to = headers.get("To", "")
    else:
        to = headers.get("Reply-To") or sender

    cc = None
    if reply_all:
        taken = {a.lower() for _, a in getaddresses([to])} | self_addresses
        keep = []
        for name, addr in getaddresses([headers.get("To", ""), headers.get("Cc", "")]):
            if addr and addr.lower() not in taken:
                taken.add(addr.lower())
                keep.append(formataddr((name, addr)))
        cc = ", ".join(keep) or None

    quote = None
    if want_quote:
        bodies = _extract_message_bodies(payload)
        quote = {"date": headers.get("Date", ""), "from": sender,
                 "text": bodies.get("text", ""), "html": bodies.get("html", "")}

    return {
        "thread_id": original.get("threadId"),
        "in_reply_to": rfc_id,
        "references": references,
        "subject": headers.get("Subject", ""),
        "to": to,
        "cc": cc,
        "quote": quote,
    }


def compose_message(
    service,
    subject=None,
    body=None,
    body_file=None,
    body_format=None,
    style="letter",
    to=None,
    cc=None,
    bcc=None,
    from_email=None,
    signature=False,
    reply_to=None,
    reply_all=False,
    quote=False,
    thread_id=None,
    in_reply_to=None,
    references=None,
    attachments=None,
    attachment_data=None,
):
    """
    Build a message from CLI-level options. attachments are local paths;
    attachment_data are already-loaded {"filename","data","ctype"} dicts. Reads (never writes) the Gmail
    API for Send-As aliases, signatures and the message being replied to.

    Returns:
        (EmailMessage, html_or_None, inline_images, thread_id)
    """
    if (reply_all or quote) and not reply_to:
        raise ValueError("--reply-all and --quote need --reply-to.")
    if reply_to and (thread_id or in_reply_to or references):
        raise ValueError(
            "--reply-to sets threading itself; drop --thread-id/--in-reply-to/--references.")
    if not reply_to and not subject:
        raise ValueError("--subject is required unless --reply-to is given.")

    text, fmt = compose.load_body(body, body_file, body_format)
    base_dir = os.path.dirname(os.path.abspath(body_file)) if body_file else os.getcwd()

    aliases = None
    if from_email or signature or reply_to:
        aliases = _send_as_aliases(service)
    sig = None
    if from_email or signature:
        alias = _pick_alias(aliases, from_email)
        if signature:
            sig = (alias.get("signature") or "").strip()
            if not sig:
                raise ValueError("No Gmail signature is set for %s."
                                 % alias.get("sendAsEmail"))

    quote_src = None
    if reply_to:
        self_addresses = {a.get("sendAsEmail", "").lower() for a in aliases}
        ctx = _reply_context(service, reply_to, self_addresses, reply_all, quote)
        thread_id = ctx["thread_id"]
        in_reply_to = ctx["in_reply_to"]
        references = ctx["references"]
        subject = subject or ctx["subject"]
        to = to or ctx["to"]
        cc = cc or ctx["cc"]
        quote_src = ctx["quote"]
    elif thread_id:
        # Fail on a bad thread id (e.g. one copied from a Gmail web URL) instead
        # of letting Gmail silently create a standalone message.
        service.users().threads().get(userId="me", id=thread_id,
                                      format="minimal").execute()

    text_part, html_part, images = compose.render(
        text, fmt, style=style, signature=sig, quote=quote_src, base_dir=base_dir)
    msg = compose.build_message(
        subject, text_part, html=html_part, images=images,
        attachments=compose.read_attachments(attachments) + (attachment_data or []),
        to=to, cc=cc, bcc=bcc,
        from_email=from_email, in_reply_to=in_reply_to, references=references)
    return msg, html_part, images, thread_id


def _encode(msg):
    return base64.urlsafe_b64encode(msg.as_bytes()).decode()


# ---------------------------------------------------------------------------
# Public tool functions
# ---------------------------------------------------------------------------

def search_messages(service, query, max_results=10, page_token=None):
    """
    Search/list messages in a Gmail account.

    Args:
        service: Gmail API service object.
        query: Gmail search query string.
        max_results: Maximum number of results (default 10).
        page_token: Token for pagination (optional).

    Returns:
        dict with keys 'messages' (list of {id, threadId, subject, from,
        date, snippet}) and 'nextPageToken' (str or None).
    """
    request_params = {
        "userId": "me",
        "q": query,
        "maxResults": max_results,
    }
    if page_token:
        request_params["pageToken"] = page_token

    response = service.users().messages().list(**request_params).execute()

    raw_messages = response.get("messages", []) or []
    next_page_token = response.get("nextPageToken")

    # Enrich each message with subject, from, date, snippet: one batched
    # round trip. A message deleted between list and get is just gone.
    requests = [
        service.users().messages().get(
            userId="me",
            id=msg["id"],
            format="metadata",
            metadataHeaders=["Subject", "From", "Date"],
        )
        for msg in raw_messages
    ]
    metas = batch_execute(service, requests, missing_ok=True)
    enriched = []
    for msg, meta in zip(raw_messages, metas):
        if meta is None:
            continue
        headers = _extract_headers(meta.get("payload", {}),
                                   ["Subject", "From", "Date"])
        enriched.append({
            "id": msg["id"],
            "threadId": msg["threadId"],
            "subject": headers.get("Subject", ""),
            "from": headers.get("From", ""),
            "date": headers.get("Date", ""),
            "snippet": meta.get("snippet", ""),
        })

    return {
        "messages": enriched,
        "nextPageToken": next_page_token,
    }


def get_message(service, message_id):
    """
    Get a specific Gmail message with full content.

    Args:
        service: Gmail API service object.
        message_id: The unique message ID.

    Returns:
        dict with keys: id, threadId, subject, from, to, cc, date,
        messageId (RFC822), body, attachments.
    """
    message_full = (
        service.users()
        .messages()
        .get(userId="me", id=message_id, format="full")
        .execute()
    )
    return shape_message(message_full)


def shape_message(message_full):
    """The gmail-read result for a format=full message resource."""
    payload = message_full.get("payload", {})
    headers = _extract_headers(payload, GMAIL_METADATA_HEADERS)
    bodies = _extract_message_bodies(payload)
    body_content = _format_body_content(
        bodies.get("text", ""), bodies.get("html", "")
    )
    attachments = _extract_attachments(payload)

    return {
        "id": message_full.get("id"),
        "threadId": message_full.get("threadId"),
        "subject": headers.get("Subject", "(no subject)"),
        "from": headers.get("From", "(unknown sender)"),
        "to": headers.get("To", ""),
        "cc": headers.get("Cc", ""),
        "date": headers.get("Date", "(unknown date)"),
        "messageId": headers.get("Message-ID", ""),
        "body": body_content,
        "attachments": attachments,
    }


def _extract_headers(payload, header_names):
    """
    Extract specified headers from a Gmail message payload.

    Returns:
        Dict mapping header names to their values.
    """
    headers = {}
    target_headers = {name.lower(): name for name in header_names}
    for header in payload.get("headers", []):
        header_name_lower = header["name"].lower()
        if header_name_lower in target_headers:
            headers[target_headers[header_name_lower]] = header["value"]
    return headers


def _send_as_aliases(service):
    """Return the account's Send-As aliases (includes the primary address)."""
    response = service.users().settings().sendAs().list(userId="me").execute()
    return response.get("sendAs", [])


def _pick_alias(aliases, from_email):
    """Return the alias matching from_email, or the default alias when None."""
    if from_email:
        wanted = parseaddr(from_email)[1].lower()
        for alias in aliases:
            if alias.get("sendAsEmail", "").lower() == wanted:
                return alias
        raise ValueError(
            "%s is not a Send-As alias of this account. Aliases: %s"
            % (from_email, ", ".join(a.get("sendAsEmail", "") for a in aliases)))
    for alias in aliases:
        if alias.get("isDefault"):
            return alias
    raise RuntimeError("Gmail returned no default Send-As alias.")


REPLY_HEADERS = ["Subject", "From", "To", "Cc", "Reply-To", "Message-ID",
                 "References", "Date"]


def _reply_context(service, message_id, self_addresses, reply_all, want_quote):
    """Derive threading, subject, recipients and quote from the message replied to."""
    params = {"userId": "me", "id": message_id}
    if want_quote:
        params["format"] = "full"
    else:
        params["format"] = "metadata"
        params["metadataHeaders"] = REPLY_HEADERS
    original = service.users().messages().get(**params).execute()
    payload = original.get("payload", {})
    headers = _extract_headers(payload, REPLY_HEADERS)

    rfc_id = headers.get("Message-ID")
    if not rfc_id:
        raise ValueError("Message %s has no Message-ID header; cannot thread a reply."
                         % message_id)
    references = ("%s %s" % (headers.get("References", ""), rfc_id)).strip()

    sender = headers.get("From", "")
    if parseaddr(sender)[1].lower() in self_addresses:
        # Replying to my own message: answer the people I wrote to.
        to = headers.get("To", "")
    else:
        to = headers.get("Reply-To") or sender

    cc = None
    if reply_all:
        taken = {a.lower() for _, a in getaddresses([to])} | self_addresses
        keep = []
        for name, addr in getaddresses([headers.get("To", ""), headers.get("Cc", "")]):
            if addr and addr.lower() not in taken:
                taken.add(addr.lower())
                keep.append(formataddr((name, addr)))
        cc = ", ".join(keep) or None

    quote = None
    if want_quote:
        bodies = _extract_message_bodies(payload)
        quote = {"date": headers.get("Date", ""), "from": sender,
                 "text": bodies.get("text", ""), "html": bodies.get("html", "")}

    return {
        "thread_id": original.get("threadId"),
        "in_reply_to": rfc_id,
        "references": references,
        "subject": headers.get("Subject", ""),
        "to": to,
        "cc": cc,
        "quote": quote,
    }


def compose_message(
    service,
    subject=None,
    body=None,
    body_file=None,
    body_format=None,
    style="letter",
    to=None,
    cc=None,
    bcc=None,
    from_email=None,
    signature=False,
    reply_to=None,
    reply_all=False,
    quote=False,
    thread_id=None,
    in_reply_to=None,
    references=None,
    attachments=None,
    attachment_data=None,
):
    """
    Build a message from CLI-level options. attachments are local paths;
    attachment_data are already-loaded {"filename","data","ctype"} dicts. Reads (never writes) the Gmail
    API for Send-As aliases, signatures and the message being replied to.

    Returns:
        (EmailMessage, html_or_None, inline_images, thread_id)
    """
    if (reply_all or quote) and not reply_to:
        raise ValueError("--reply-all and --quote need --reply-to.")
    if reply_to and (thread_id or in_reply_to or references):
        raise ValueError(
            "--reply-to sets threading itself; drop --thread-id/--in-reply-to/--references.")
    if not reply_to and not subject:
        raise ValueError("--subject is required unless --reply-to is given.")

    text, fmt = compose.load_body(body, body_file, body_format)
    base_dir = os.path.dirname(os.path.abspath(body_file)) if body_file else os.getcwd()

    aliases = None
    if from_email or signature or reply_to:
        aliases = _send_as_aliases(service)
    sig = None
    if from_email or signature:
        alias = _pick_alias(aliases, from_email)
        if signature:
            sig = (alias.get("signature") or "").strip()
            if not sig:
                raise ValueError("No Gmail signature is set for %s."
                                 % alias.get("sendAsEmail"))

    quote_src = None
    if reply_to:
        self_addresses = {a.get("sendAsEmail", "").lower() for a in aliases}
        ctx = _reply_context(service, reply_to, self_addresses, reply_all, quote)
        thread_id = ctx["thread_id"]
        in_reply_to = ctx["in_reply_to"]
        references = ctx["references"]
        subject = subject or ctx["subject"]
        to = to or ctx["to"]
        cc = cc or ctx["cc"]
        quote_src = ctx["quote"]
    elif thread_id:
        # Fail on a bad thread id (e.g. one copied from a Gmail web URL) instead
        # of letting Gmail silently create a standalone message.
        service.users().threads().get(userId="me", id=thread_id,
                                      format="minimal").execute()

    text_part, html_part, images = compose.render(
        text, fmt, style=style, signature=sig, quote=quote_src, base_dir=base_dir)
    msg = compose.build_message(
        subject, text_part, html=html_part, images=images,
        attachments=compose.read_attachments(attachments) + (attachment_data or []),
        to=to, cc=cc, bcc=bcc,
        from_email=from_email, in_reply_to=in_reply_to, references=references)
    return msg, html_part, images, thread_id


def _encode(msg):
    return base64.urlsafe_b64encode(msg.as_bytes()).decode()


# ---------------------------------------------------------------------------
# Public tool functions
# ---------------------------------------------------------------------------

def search_messages(service, query, max_results=10, page_token=None):
    """
    Search/list messages in a Gmail account.

    Args:
        service: Gmail API service object.
        query: Gmail search query string.
        max_results: Maximum number of results (default 10).
        page_token: Token for pagination (optional).

    Returns:
        dict with keys 'messages' (list of {id, threadId, subject, from,
        date, snippet}) and 'nextPageToken' (str or None).
    """
    request_params = {
        "userId": "me",
        "q": query,
        "maxResults": max_results,
    }
    if page_token:
        request_params["pageToken"] = page_token

    response = service.users().messages().list(**request_params).execute()

    raw_messages = response.get("messages", []) or []
    next_page_token = response.get("nextPageToken")

    # Enrich each message with subject, from, date, snippet
    enriched = []
    for msg in raw_messages:
        try:
            meta = service.users().messages().get(
                userId="me",
                id=msg["id"],
                format="metadata",
                metadataHeaders=["Subject", "From", "Date"],
            ).execute()
            headers = _extract_headers(meta.get("payload", {}),
                                       ["Subject", "From", "Date"])
            enriched.append({
                "id": msg["id"],
                "threadId": msg["threadId"],
                "subject": headers.get("Subject", ""),
                "from": headers.get("From", ""),
                "date": headers.get("Date", ""),
                "snippet": meta.get("snippet", ""),
            })
        except Exception:
            enriched.append(msg)

    return {
        "messages": enriched,
        "nextPageToken": next_page_token,
    }


def get_message(service, message_id):
    """
    Get a specific Gmail message with full content.

    Args:
        service: Gmail API service object.
        message_id: The unique message ID.

    Returns:
        dict with keys: id, threadId, subject, from, to, cc, date,
        messageId (RFC822), body, attachments.
    """
    # Fetch metadata for headers
    message_metadata = (
        service.users()
        .messages()
        .get(
            userId="me",
            id=message_id,
            format="metadata",
            metadataHeaders=GMAIL_METADATA_HEADERS,
        )
        .execute()
    )

    headers = _extract_headers(
        message_metadata.get("payload", {}), GMAIL_METADATA_HEADERS
    )

    # Fetch full message for body
    message_full = (
        service.users()
        .messages()
        .get(userId="me", id=message_id, format="full")
        .execute()
    )

    payload = message_full.get("payload", {})
    bodies = _extract_message_bodies(payload)
    body_content = _format_body_content(
        bodies.get("text", ""), bodies.get("html", "")
    )
    attachments = _extract_attachments(payload)

    return {
        "id": message_full.get("id"),
        "threadId": message_full.get("threadId"),
        "subject": headers.get("Subject", "(no subject)"),
        "from": headers.get("From", "(unknown sender)"),
        "to": headers.get("To", ""),
        "cc": headers.get("Cc", ""),
        "date": headers.get("Date", "(unknown date)"),
        "messageId": headers.get("Message-ID", ""),
        "body": body_content,
        "attachments": attachments,
    }


def download_attachment(service, message_id, output_dir, attachment_id=None,
                        filename=None):
    """
    Download a single attachment from a Gmail message to a local directory.

    Selection logic (fail-fast, no guessing):
        - If attachment_id is given, download that attachment.
        - Else if filename is given, match an attachment by filename.
        - Else if the message has exactly one attachment, download it.
        - Else raise an error listing the available filenames.

    Args:
        service: Gmail API service object.
        message_id: The message ID that holds the attachment.
        output_dir: Local directory to save the attachment into (created if
            needed).
        attachment_id: Specific attachment ID to download (optional).
        filename: Attachment filename to match (optional).

    Returns:
        dict with keys: saved_path, filename, mimeType, size_bytes.
    """
    message_full = (
        service.users()
        .messages()
        .get(userId="me", id=message_id, format="full")
        .execute()
    )
    payload = message_full.get("payload", {})
    attachments = _extract_attachments(payload)

    if not attachments:
        raise RuntimeError(
            "Message '%s' has no attachments." % message_id
        )

    selected = None
    if attachment_id:
        for att in attachments:
            if att["attachmentId"] == attachment_id:
                selected = att
                break
        if selected is None:
            raise RuntimeError(
                "No attachment with attachmentId '%s' in message '%s'. "
                "Available: %s"
                % (attachment_id, message_id,
                   ", ".join(a["filename"] for a in attachments))
            )
    elif filename:
        for att in attachments:
            if att["filename"] == filename:
                selected = att
                break
        if selected is None:
            raise RuntimeError(
                "No attachment named '%s' in message '%s'. Available: %s"
                % (filename, message_id,
                   ", ".join(a["filename"] for a in attachments))
            )
    elif len(attachments) == 1:
        selected = attachments[0]
    else:
        raise RuntimeError(
            "Message '%s' has %d attachments; specify --attachment-id or "
            "--filename. Available: %s"
            % (message_id, len(attachments),
               ", ".join(a["filename"] for a in attachments))
        )

    attachment = (
        service.users()
        .messages()
        .attachments()
        .get(userId="me", messageId=message_id, id=selected["attachmentId"])
        .execute()
    )
    data = attachment.get("data")
    if data is None:
        raise RuntimeError(
            "Attachment '%s' returned no data." % selected["filename"]
        )
    file_bytes = base64.urlsafe_b64decode(data)

    safe_name = os.path.basename(selected["filename"].replace("\\", "/"))
    if not safe_name:
        raise RuntimeError(
            "Attachment filename '%s' is not a safe basename."
            % selected["filename"]
        )

    os.makedirs(output_dir, exist_ok=True)
    saved_path = os.path.join(output_dir, safe_name)
    with open(saved_path, "wb") as handle:
        handle.write(file_bytes)

    return {
        "saved_path": os.path.abspath(saved_path),
        "filename": safe_name,
        "mimeType": selected["mimeType"],
        "size_bytes": len(file_bytes),
    }


def create_draft(service, dry_run=False, out_dir=None, **compose_args):
    """
    Create a draft email. compose_args are those of compose_message().

    With dry_run, writes message.eml (and preview.html for HTML bodies) into
    out_dir and creates nothing in Gmail.

    Returns:
        dict with 'draftId', 'messageId', 'threadId' -- or the preview paths.
    """
    if dry_run and not out_dir:
        raise ValueError("--dry-run needs --out DIR.")
    msg, html, images, tid = compose_message(service, **compose_args)
    if dry_run:
        result = compose.write_preview(msg, html, images, out_dir)
        result.update({"dry_run": True, "threadId": tid})
        return result

    draft_body = {"message": {"raw": _encode(msg)}}
    if tid:
        draft_body["message"]["threadId"] = tid
    created_draft = (
        service.users().drafts().create(userId="me", body=draft_body).execute()
    )
    message = created_draft.get("message", {})
    return {
        "draftId": created_draft.get("id"),
        "messageId": message.get("id"),
        "threadId": message.get("threadId"),
    }


def send_message(service, dry_run=False, out_dir=None, **compose_args):
    """
    Send an email message. compose_args are those of compose_message().

    Returns:
        dict with 'messageId' and 'threadId' -- or the preview paths on dry_run.
    """
    if dry_run and not out_dir:
        raise ValueError("--dry-run needs --out DIR.")
    msg, html, images, tid = compose_message(service, **compose_args)
    if not msg["To"]:
        raise ValueError("gmail-send needs a recipient: pass --to or --reply-to.")
    if dry_run:
        result = compose.write_preview(msg, html, images, out_dir)
        result.update({"dry_run": True, "threadId": tid})
        return result

    send_body = {"raw": _encode(msg)}
    if tid:
        send_body["threadId"] = tid
    sent_message = (
        service.users().messages().send(userId="me", body=send_body).execute()
    )
    return {
        "messageId": sent_message.get("id"),
        "threadId": sent_message.get("threadId"),
    }


# ---------------------------------------------------------------------------
# Draft lifecycle
# ---------------------------------------------------------------------------

DRAFT_HEADERS = ["From", "To", "Cc", "Bcc", "Subject", "Date", "In-Reply-To",
                 "References"]


def _not_found_as_value_error(draft_id, call):
    """Run call(); turn a 404 into a clear 'Draft not found' error."""
    try:
        return call()
    except HttpError as exc:
        if exc.resp.status == 404:
            raise ValueError("Draft not found: %s" % draft_id)
        raise


def list_drafts(service, query=None, max_results=10):
    """
    List drafts, optionally filtered with Gmail search syntax.

    Returns:
        dict with 'drafts' (draftId, messageId, threadId, to, cc, subject,
        date, snippet) and 'count'.
    """
    params = {"userId": "me", "maxResults": max_results}
    if query:
        params["q"] = query
    response = service.users().drafts().list(**params).execute()

    drafts = []
    for item in response.get("drafts", []) or []:
        full = service.users().drafts().get(userId="me", id=item["id"],
                                            format="metadata").execute()
        message = full.get("message", {})
        headers = _extract_headers(message.get("payload", {}),
                                   ["To", "Cc", "Subject", "Date"])
        drafts.append({
            "draftId": item["id"],
            "messageId": message.get("id"),
            "threadId": message.get("threadId"),
            "to": headers.get("To", ""),
            "cc": headers.get("Cc", ""),
            "subject": headers.get("Subject", ""),
            "date": headers.get("Date", ""),
            "snippet": message.get("snippet", ""),
        })
    return {"drafts": drafts, "count": len(drafts)}


def get_draft(service, draft_id):
    """
    Get one draft with headers, both bodies and attachment metadata.
    """
    draft = _not_found_as_value_error(draft_id, lambda: service.users().drafts().get(
        userId="me", id=draft_id, format="full").execute())
    message = draft.get("message", {})
    payload = message.get("payload", {})
    headers = _extract_headers(payload, DRAFT_HEADERS)
    bodies = _extract_message_bodies(payload)
    return {
        "draftId": draft.get("id"),
        "messageId": message.get("id"),
        "threadId": message.get("threadId"),
        "headers": headers,
        "text": bodies.get("text", ""),
        "html": bodies.get("html", ""),
        "attachments": _extract_attachments(payload),
    }


def _strip_attachments(msg):
    """Remove top-level attachments from a multipart/mixed message."""
    if msg.get_content_type() == "multipart/mixed":
        msg.set_payload([p for p in msg.iter_parts() if not p.is_attachment()])


def update_draft(
    service,
    draft_id,
    subject=None,
    body=None,
    body_file=None,
    body_format=None,
    style="letter",
    to=None,
    cc=None,
    bcc=None,
    from_email=None,
    signature=False,
    attachments=None,
    no_attachments=False,
):
    """
    Patch a draft: fields not given are kept from the existing draft,
    including its thread. Existing attachments are kept unless attachments
    (replace them) or no_attachments is given.

    Returns:
        dict with draftId, messageId, threadId and the attachment filenames.
    """
    if attachments and no_attachments:
        raise ValueError("Use either --attach or --no-attachments, not both.")
    body_given = body is not None or body_file is not None
    if signature and not body_given:
        raise ValueError("--signature needs a new body (--body or --body-file).")

    draft = _not_found_as_value_error(draft_id, lambda: service.users().drafts().get(
        userId="me", id=draft_id, format="raw").execute())
    message = draft.get("message", {})
    thread_id = message.get("threadId")
    old = email.message_from_bytes(base64.urlsafe_b64decode(message["raw"]),
                                   policy=email.policy.default)

    if body_given:
        if attachments or no_attachments:
            kept = []
        else:
            kept = [{"filename": a.get_filename(), "data": a.get_payload(decode=True),
                     "ctype": a.get_content_type()} for a in old.iter_attachments()]
        msg, _, _, _ = compose_message(
            service,
            subject=subject or old["Subject"],
            body=body,
            body_file=body_file,
            body_format=body_format,
            style=style,
            to=to or old["To"],
            cc=cc or old["Cc"],
            bcc=bcc or old["Bcc"],
            from_email=from_email,
            signature=signature,
            in_reply_to=old["In-Reply-To"],
            references=old["References"],
            attachments=attachments,
            attachment_data=kept,
        )
        if not from_email and old["From"]:
            msg["From"] = old["From"]
    else:
        msg = old
        if from_email:
            _pick_alias(_send_as_aliases(service), from_email)
        for name, value in (("Subject", subject), ("To", to), ("Cc", cc), ("Bcc", bcc),
                            ("From", from_email)):
            if value:
                del msg[name]
                msg[name] = value
        if attachments or no_attachments:
            new_atts = compose.read_attachments(attachments)
            compose.check_total_size(new_atts)
            _strip_attachments(msg)
            compose.add_attachments(msg, new_atts)

    update_body = {"id": draft_id, "message": {"raw": _encode(msg)}}
    if thread_id:
        update_body["message"]["threadId"] = thread_id
    updated = service.users().drafts().update(userId="me", id=draft_id,
                                              body=update_body).execute()
    updated_message = updated.get("message", {})
    return {
        "draftId": updated.get("id"),
        "messageId": updated_message.get("id"),
        "threadId": updated_message.get("threadId"),
        "attachments": [a.get_filename() for a in msg.iter_attachments()],
    }


def delete_draft(service, draft_id):
    """Permanently delete a draft."""
    _not_found_as_value_error(draft_id, lambda: service.users().drafts().delete(
        userId="me", id=draft_id).execute())
    return {"deleted": draft_id}


def send_draft(service, draft_id):
    """Send an existing draft."""
    sent = _not_found_as_value_error(draft_id, lambda: service.users().drafts().send(
        userId="me", body={"id": draft_id}).execute())
    return {"messageId": sent.get("id"), "threadId": sent.get("threadId")}


def get_thread(service, thread_id):
    """
    Get a complete Gmail conversation thread with all messages.

    Args:
        service: Gmail API service object.
        thread_id: The unique thread ID.

    Returns:
        dict with keys: threadId, subject, messageCount, messages.
        Each message contains: id, from, date, subject, body.
    """
    thread_response = (
        service.users()
        .threads()
        .get(userId="me", id=thread_id, format="full")
        .execute()
    )

    raw_messages = thread_response.get("messages", [])
    if not raw_messages:
        return {
            "threadId": thread_id,
            "subject": "",
            "messageCount": 0,
            "messages": [],
        }

    # Extract thread subject from the first message
    first_headers = {
        h["name"]: h["value"]
        for h in raw_messages[0].get("payload", {}).get("headers", [])
    }
    thread_subject = first_headers.get("Subject", "(no subject)")

    messages = []
    for msg in raw_messages:
        hdrs = {
            h["name"]: h["value"]
            for h in msg.get("payload", {}).get("headers", [])
        }
        payload = msg.get("payload", {})
        bodies = _extract_message_bodies(payload)
        body_content = _format_body_content(
            bodies.get("text", ""), bodies.get("html", "")
        )

        messages.append({
            "id": msg.get("id"),
            "from": hdrs.get("From", "(unknown sender)"),
            "date": hdrs.get("Date", "(unknown date)"),
            "subject": hdrs.get("Subject", "(no subject)"),
            "body": body_content,
        })

    return {
        "threadId": thread_id,
        "subject": thread_subject,
        "messageCount": len(messages),
        "messages": messages,
    }


def list_labels(service):
    """
    List all labels in a Gmail account.

    Args:
        service: Gmail API service object.

    Returns:
        dict with 'labels' list. Each label has id, name, type.
    """
    response = service.users().labels().list(userId="me").execute()
    raw_labels = response.get("labels", [])

    labels = []
    for label in raw_labels:
        labels.append({
            "id": label.get("id"),
            "name": label.get("name"),
            "type": label.get("type"),
        })

    return {"labels": labels}


# ---------------------------------------------------------------------------
# Triage: labels, archive, star, read state, trash
# ---------------------------------------------------------------------------

def _resolve_labels(service, names):
    """Map label names (case-insensitive) or ids to label ids. Unknown -> error."""
    if not names:
        return []
    response = service.users().labels().list(userId="me").execute()
    by_key = {}
    for label in response.get("labels", []):
        by_key[label["name"].lower()] = label["id"]
        by_key[label["id"].lower()] = label["id"]
    ids, missing = [], []
    for name in names:
        label_id = by_key.get(name.lower())
        if label_id is None:
            missing.append(name)
        elif label_id not in ids:
            ids.append(label_id)
    if missing:
        raise ValueError("Unknown label(s): %s. Create them with gmail-label-create."
                         % ", ".join(missing))
    return ids


def modify_messages(
    service,
    message_ids=None,
    thread_ids=None,
    query=None,
    max_results=None,
    add=None,
    remove=None,
    archive=False,
    star=False,
    unstar=False,
    read=False,
    unread=False,
    dry_run=False,
):
    """
    Add/remove labels on messages, threads, or the messages matching a query.
    Shortcuts: archive (remove INBOX), star/unstar (STARRED), read/unread (UNREAD).

    Returns:
        dict with kind, ids, modified count, added and removed label names --
        or, with dry_run, what would be changed.
    """
    if sum(bool(x) for x in (message_ids, thread_ids, query)) != 1:
        raise ValueError("Give exactly one of --message-id, --thread-id or --query.")
    if query and not max_results:
        raise ValueError("--query needs --max (at most 500).")
    if max_results and max_results > 500:
        raise ValueError("--max is limited to 500.")

    add_names = list(add or [])
    remove_names = list(remove or [])
    if archive:
        remove_names.append("INBOX")
    if star:
        add_names.append("STARRED")
    if unstar:
        remove_names.append("STARRED")
    if read:
        remove_names.append("UNREAD")
    if unread:
        add_names.append("UNREAD")
    add_ids = _resolve_labels(service, add_names)
    remove_ids = _resolve_labels(service, remove_names)
    clash = set(add_ids) & set(remove_ids)
    if clash:
        raise ValueError("Label(s) both added and removed: %s" % ", ".join(sorted(clash)))
    if not add_ids and not remove_ids:
        raise ValueError("Nothing to change: give --add, --remove or a shortcut flag.")

    summary = {"added": add_names, "removed": remove_names}
    if query:
        found = search_messages(service, query, max_results=max_results)["messages"]
        message_ids = [m["id"] for m in found]
        if dry_run:
            summary.update({"dry_run": True, "matched": len(found), "messages": found})
            return summary
    elif dry_run:
        summary.update({"dry_run": True, "message_ids": message_ids or [],
                        "thread_ids": thread_ids or []})
        return summary

    changes = {"addLabelIds": add_ids, "removeLabelIds": remove_ids}
    if thread_ids:
        for thread_id in thread_ids:
            service.users().threads().modify(userId="me", id=thread_id,
                                             body=changes).execute()
        summary.update({"kind": "thread", "ids": thread_ids, "modified": len(thread_ids)})
        return summary

    if message_ids:
        body = dict(changes, ids=message_ids)
        service.users().messages().batchModify(userId="me", body=body).execute()
    summary.update({"kind": "message", "ids": message_ids, "modified": len(message_ids)})
    return summary


def trash(service, message_id=None, thread_id=None, restore=False):
    """Move a message or thread to Trash, or restore it with restore=True."""
    if bool(message_id) == bool(thread_id):
        raise ValueError("Give exactly one of --message-id or --thread-id.")
    if message_id:
        resource, target, kind = service.users().messages(), message_id, "message"
    else:
        resource, target, kind = service.users().threads(), thread_id, "thread"
    call = resource.untrash if restore else resource.trash
    response = call(userId="me", id=target).execute()
    return {"kind": kind, "id": target, "trashed": not restore,
            "labelIds": response.get("labelIds")}


def create_label(service, name):
    """Create a user label. Nested names use '/', e.g. 'Club/Board'."""
    existing = service.users().labels().list(userId="me").execute().get("labels", [])
    if any(label["name"].lower() == name.lower() for label in existing):
        raise ValueError("Label already exists: %s" % name)
    label = service.users().labels().create(userId="me", body={
        "name": name,
        "labelListVisibility": "labelShow",
        "messageListVisibility": "show",
    }).execute()
    return {"id": label.get("id"), "name": label.get("name")}
