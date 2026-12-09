"""In-memory Gmail with a history log, behind the same methods as store_gmail.GmailApi."""
import base64
import time

from lib.store_gmail import HIDDEN_LABELS, WINDOW_DAYS, HistoryExpired

DAY_MS = 86400 * 1000

SYSTEM_LABELS = ["INBOX", "UNREAD", "STARRED", "SENT", "TRASH", "SPAM"]


class FakeMailbox:
    def __init__(self, page_size=2):
        self.history_id = 100
        self.messages = {}
        self.history = []
        self.oldest_history = 0
        self.page_size = page_size
        self.labels = [{"id": l, "name": l, "type": "system"} for l in SYSTEM_LABELS]
        self.labels.append({"id": "Label_1", "name": "Club/Board", "type": "user"})
        self.calls = {}

    def _bump(self):
        self.history_id += 1
        return self.history_id

    def add(self, message_id, subject="Hello", sender="ann@example.com",
            labels=("INBOX", "UNREAD"), age_days=0, body="hello body"):
        record_id = self._bump()
        self.messages[message_id] = {
            "id": message_id, "threadId": "t" + message_id, "labelIds": list(labels),
            "snippet": body[:40], "historyId": str(record_id),
            "internalDate": str(int(time.time() * 1000 - age_days * DAY_MS)),
            "headers": {"From": sender, "To": "me@example.com", "Subject": subject,
                        "Date": "Mon, 26 Oct 2026 10:00:00 -0700"},
            "body": body,
        }
        self.history.append({"id": str(record_id), "messagesAdded": [
            {"message": self._ref(message_id)}]})

    def modify(self, message_id, add=(), remove=()):
        record_id = self._bump()
        message = self.messages[message_id]
        message["labelIds"] = sorted((set(message["labelIds"]) | set(add)) - set(remove))
        message["historyId"] = str(record_id)
        record = {"id": str(record_id)}
        if add:
            record["labelsAdded"] = [{"message": self._ref(message_id), "labelIds": list(add)}]
        if remove:
            record["labelsRemoved"] = [{"message": self._ref(message_id),
                                        "labelIds": list(remove)}]
        self.history.append(record)

    def delete(self, message_id):
        record_id = self._bump()
        self.messages.pop(message_id)
        self.history.append({"id": str(record_id), "messagesDeleted": [
            {"message": {"id": message_id, "threadId": "t" + message_id}}]})

    def expire_history(self):
        """Every cursor older than now is gone; the current historyId stays valid."""
        self.oldest_history = self.history_id

    def _ref(self, message_id):
        message = self.messages[message_id]
        return {"id": message_id, "threadId": message["threadId"],
                "labelIds": list(message["labelIds"])}

    def metadata(self, message_id):
        message = self.messages.get(message_id)
        if message is None:
            return None
        return {"id": message_id, "threadId": message["threadId"],
                "labelIds": list(message["labelIds"]), "snippet": message["snippet"],
                "historyId": message["historyId"], "internalDate": message["internalDate"],
                "payload": {"headers": [{"name": k, "value": v}
                                        for k, v in message["headers"].items()]}}


class FakeGmailApi:
    def __init__(self, mailbox):
        self.mailbox = mailbox
        self.on_get_metadata = None

    def _count(self, name):
        self.mailbox.calls[name] = self.mailbox.calls.get(name, 0) + 1

    def profile(self):
        self._count("profile")
        return {"historyId": str(self.mailbox.history_id)}

    def list_ids(self, page_token=None, label_id=None):
        self._count("list_ids")
        floor = time.time() * 1000 - WINDOW_DAYS * DAY_MS
        visible = [m for m in self.mailbox.messages.values()
                   if int(m["internalDate"]) >= floor
                   and not any(l in m["labelIds"] for l in HIDDEN_LABELS)
                   and (label_id is None or label_id in m["labelIds"])]
        visible.sort(key=lambda m: -int(m["internalDate"]))
        start = int(page_token or 0)
        page = visible[start:start + self.mailbox.page_size]
        next_token = str(start + self.mailbox.page_size) \
            if start + self.mailbox.page_size < len(visible) else None
        return [{"id": m["id"], "threadId": m["threadId"]} for m in page], next_token

    def reserve(self, units):
        self._count("reserve")

    def get_metadata(self, ids, prepaid=False):
        self._count("get_metadata")
        if self.on_get_metadata:
            return self.on_get_metadata(ids)
        return [self.mailbox.metadata(message_id) for message_id in ids]

    def history_page(self, start_history_id, page_token=None, with_labels=False):
        self._count("history_page")
        if int(start_history_id) < self.mailbox.oldest_history:
            raise HistoryExpired("404 Requested entity was not found.")
        records = [r for r in self.mailbox.history if int(r["id"]) > int(start_history_id)]
        page = {"history": records, "historyId": str(self.mailbox.history_id)}
        return page, (list(self.mailbox.labels) if with_labels else None)

    def labels(self):
        self._count("labels")
        return list(self.mailbox.labels)

    def get_full(self, message_id):
        self._count("get_full")
        message = self.mailbox.messages[message_id]
        return {"id": message_id, "threadId": message["threadId"], "payload": {
            "mimeType": "text/plain",
            "headers": [{"name": k, "value": v} for k, v in message["headers"].items()],
            "body": {"data": base64.urlsafe_b64encode(message["body"].encode()).decode()}}}
