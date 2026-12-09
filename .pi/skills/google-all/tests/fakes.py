"""Minimal fake of the googleapiclient Gmail service, enough for offline tests."""
import base64
import email
from email import policy
from unittest.mock import MagicMock


def parse_raw(raw):
    return email.message_from_bytes(base64.urlsafe_b64decode(raw), policy=policy.default)


def headers_payload(headers, text=None, html=None):
    """Build a Gmail API payload dict with the given headers and bodies."""
    payload = {"mimeType": "multipart/alternative",
               "headers": [{"name": k, "value": v} for k, v in headers.items()],
               "parts": []}
    if text is not None:
        payload["parts"].append({"mimeType": "text/plain", "body": {
            "data": base64.urlsafe_b64encode(text.encode()).decode()}})
    if html is not None:
        payload["parts"].append({"mimeType": "text/html", "body": {
            "data": base64.urlsafe_b64encode(html.encode()).decode()}})
    return payload


def fake_gmail(send_as=None, messages=None, threads=None):
    """send_as: list of alias dicts. messages: {id: message resource}.
    threads: set of valid thread ids."""
    svc = MagicMock()
    users = svc.users.return_value
    send_as = send_as if send_as is not None else [
        {"sendAsEmail": "me@example.com", "isDefault": True, "isPrimary": True,
         "signature": ""}]
    users.settings.return_value.sendAs.return_value.list.return_value.execute.return_value = {
        "sendAs": send_as}

    messages = messages or {}

    def get_message(userId, id, **kw):
        req = MagicMock()
        if id not in messages:
            req.execute.side_effect = RuntimeError("<HttpError 404 Invalid id value %s>" % id)
        else:
            req.execute.return_value = messages[id]
        return req

    users.messages.return_value.get.side_effect = get_message

    threads = threads or set()

    def get_thread(userId, id, **kw):
        req = MagicMock()
        if id not in threads:
            req.execute.side_effect = RuntimeError("<HttpError 404 Invalid id value %s>" % id)
        else:
            req.execute.return_value = {"id": id}
        return req

    users.threads.return_value.get.side_effect = get_thread
    return svc
