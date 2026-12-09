"""
Live smoke check for rich email, draft lifecycle, triage and Drive writes.
NOT collected by pytest (no test_ prefix). Touches a real account:

  uv run python -X utf8 tests/live_smoke.py ACCOUNT REPLY_TARGET_MESSAGE_ID DOCX_PATH

What it creates and how it cleans up:
- Gmail drafts addressed to ACCOUNT itself; all deleted except one rich draft
  kept for a visual check in Gmail web (its id is printed).
- One reply draft in REPLY_TARGET's thread; deleted. Nothing is sent.
- One test message INSERTED into the mailbox (not sent); ends in Trash.
- Label google-all-test and google-all-test/Sub; deleted at the end.
- Drive folder google-all-live-test-<date> in My Drive; trashed at the end.
"""
import base64
import datetime
import json
import os
import subprocess
import sys
import tempfile
from email.message import EmailMessage

SKILL = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, SKILL)
from lib.services import get_service  # noqa: E402

PNG = (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06"
       b"\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\rIDATx\x9cc\xf8\x0f\x00\x00\x01\x01"
       b"\x00\x05\x18\xd8N\x00\x00\x00\x00IEND\xaeB`\x82")
TAG = "[google-all live test]"
RESULTS = []


def cli(*args):
    proc = subprocess.run([sys.executable, "-X", "utf8", os.path.join(SKILL, "google_cli.py")]
                          + list(args), capture_output=True, text=True, encoding="utf-8",
                          cwd=SKILL)
    out = json.loads(proc.stdout.strip().splitlines()[-1])
    return out


def ok(cmd_out):
    if cmd_out["status"] != "success":
        raise AssertionError("command failed: %s" % cmd_out["error"])
    return cmd_out["data"]


def check(name, cond, detail=""):
    RESULTS.append((name, bool(cond), detail))
    print("%s  %s %s" % ("PASS" if cond else "FAIL", name, detail))


def main():
    account, reply_target, docx = sys.argv[1:4]
    A = ["--account", account]
    gm = get_service("gmail", "v1", account)
    work = tempfile.mkdtemp(prefix="google-all-live-")
    with open(os.path.join(work, "logo.png"), "wb") as fh:
        fh.write(PNG)
    pdf = os.path.join(work, "test.pdf")
    with open(pdf, "wb") as fh:
        fh.write(b"%PDF-1.4 google-all live test\n")
    note = os.path.join(work, "note.md")
    with open(note, "w", encoding="utf-8") as fh:
        fh.write("# Rich draft check\n\nHello **bold** and a [link](https://example.org).\n\n"
                 "- first\n- second\n\n| Item | Value |\n|---|---|\n| a | 1 |\n\n"
                 "Inline image: ![logo](logo.png)\n\nSincerely,\nOwner\n")

    # ---------------- A: rich draft ------------------------------------------------
    rich = ok(cli("gmail-draft", *A, "--to", account, "--subject", TAG + " rich draft",
                  "--body-file", note, "--signature", "--attach", pdf))
    got = ok(cli("gmail-draft-get", *A, "--draft-id", rich["draftId"]))
    check("A1 html has inlined style, no <style>",
          'style="' in got["html"] and "<style" not in got["html"])
    check("A1 text part is the markdown source", got["text"].replace("\r\n", "\n")
          .startswith("# Rich draft check\n\nHello **bold**"))
    check("A3 signature marker present", 'data-smartmail="gmail_signature"' in got["html"])
    raw = gm.users().messages().get(userId="me", id=got["messageId"], format="full").execute()
    types = []

    def walk(part):
        types.append(part.get("mimeType"))
        for p in part.get("parts", []) or []:
            walk(p)
    walk(raw["payload"])
    check("A5 structure mixed>alternative>related>image",
          types[:2] == ["multipart/mixed", "multipart/alternative"]
          and "multipart/related" in types and "image/png" in types, str(types))
    check("A attachment present", [a["filename"] for a in got["attachments"]] == ["test.pdf"],
          str([a["filename"] for a in got["attachments"]]))

    dry = ok(cli("gmail-draft", *A, "--subject", TAG + " dry", "--body-file", note,
                 "--dry-run", "--out", os.path.join(work, "dry")))
    check("A7 dry-run wrote files", os.path.isfile(dry["eml_path"])
          and os.path.isfile(dry["preview_path"]))

    reply = ok(cli("gmail-draft", *A, "--reply-to", reply_target, "--quote",
                   "--body", "Live test reply - will be deleted."))
    rget = ok(cli("gmail-draft-get", *A, "--draft-id", reply["draftId"]))
    orig = gm.users().messages().get(userId="me", id=reply_target, format="metadata",
                                     metadataHeaders=["Message-ID"]).execute()
    check("A4 reply draft is in the original thread", reply["threadId"] == orig["threadId"],
          "%s vs %s" % (reply["threadId"], orig["threadId"]))
    check("A4 In-Reply-To set", rget["headers"].get("In-Reply-To") ==
          orig["payload"]["headers"][0]["value"])
    check("A4 subject starts Re:", rget["headers"].get("Subject", "").startswith("Re:"),
          rget["headers"].get("Subject"))
    check("A4 quote present", "wrote:" in rget["text"])

    before = ok(cli("gmail-drafts-list", *A, "--max-results", "100"))["count"]
    bad = cli("gmail-draft", *A, "--subject", TAG + " bad", "--body", "x",
              "--thread-id", "FMfcgzQXJWDsKlwtnZbvhMXjdsbCbsnK")
    after = ok(cli("gmail-drafts-list", *A, "--max-results", "100"))["count"]
    check("A edge: web-URL thread id is an error, no draft", bad["status"] == "error"
          and before == after, bad.get("error", "")[:90])
    big = os.path.join(work, "big.html")
    with open(big, "w", encoding="utf-8") as fh:
        fh.write("<p>%s</p>" % ("x" * 110000))
    over = cli("gmail-draft", *A, "--subject", TAG + " big", "--body-file", big)
    check("A6 oversize HTML refused", over["status"] == "error" and "over the" in over["error"])

    # ---------------- B: lifecycle ------------------------------------------------
    note2 = os.path.join(work, "note2.md")
    with open(note2, "w", encoding="utf-8") as fh:
        fh.write("# Rich draft check (revised)\n\nRevised **body**. ![logo](logo.png)\n\n"
                 "Sincerely,\nOwner\n")
    upd = ok(cli("gmail-draft-update", *A, "--draft-id", rich["draftId"], "--body-file", note2,
                 "--signature"))
    got2 = ok(cli("gmail-draft-get", *A, "--draft-id", rich["draftId"]))
    check("B1 same draft id, attachment kept", upd["draftId"] == rich["draftId"]
          and [a["filename"] for a in got2["attachments"]] == ["test.pdf"])
    check("B1 To and Subject kept", got2["headers"].get("To") == account
          and got2["headers"].get("Subject") == TAG + " rich draft")
    listed = ok(cli("gmail-drafts-list", *A, "--query", 'subject:"%s rich draft"' % TAG))
    check("B2 query finds exactly one rich draft", listed["count"] == 1, str(listed["count"]))
    ok(cli("gmail-draft-delete", *A, "--draft-id", reply["draftId"]))
    gone = cli("gmail-draft-get", *A, "--draft-id", reply["draftId"])
    check("B delete removed the reply draft", gone["status"] == "error")
    unknown = cli("gmail-draft-delete", *A, "--draft-id", "r-123456789")
    check("B3 unknown id named", unknown["status"] == "error"
          and "r-123456789" in unknown["error"], unknown.get("error", "")[:90])

    # ---------------- D: triage ---------------------------------------------------
    m = EmailMessage()
    m["From"] = account
    m["To"] = account
    m["Subject"] = TAG + " triage"
    m.set_content("Inserted by live_smoke.py; never sent.")
    ins = gm.users().messages().insert(userId="me", body={
        "raw": base64.urlsafe_b64encode(m.as_bytes()).decode(),
        "labelIds": ["INBOX", "UNREAD"]}).execute()
    mid = ins["id"]

    def labels():
        return set(gm.users().messages().get(userId="me", id=mid, format="minimal")
                   .execute().get("labelIds", []))

    lab = cli("gmail-label-create", *A, "--name", "google-all-test/Sub")
    check("D label create nested", lab["status"] == "success", lab.get("error", ""))
    dup = cli("gmail-label-create", *A, "--name", "google-all-test/sub")
    check("D label create duplicate refused", dup["status"] == "error")
    dry = ok(cli("gmail-modify", *A, "--query", 'subject:"%s triage"' % TAG, "--max", "5",
                 "--archive", "--dry-run"))
    check("D3 query dry-run lists, changes nothing", dry["matched"] >= 1
          and "INBOX" in labels(), str(dry["matched"]))
    ok(cli("gmail-modify", *A, "--message-id", mid, "--add", "google-all-test/Sub",
           "--archive", "--star", "--read"))
    now = labels()
    check("D1 archived, starred, read, labelled", "INBOX" not in now and "STARRED" in now
          and "UNREAD" not in now and any(x.startswith("Label_") for x in now), str(now))
    found = ok(cli("gmail-search", *A, "--query", 'in:all subject:"%s triage"' % TAG))
    check("D1 still findable with in:all", any(x["id"] == mid for x in found["messages"]))
    bad_label = cli("gmail-modify", *A, "--message-id", mid, "--add", "no-such-label-xyz")
    check("D2 unknown label refused, no change", bad_label["status"] == "error"
          and labels() == now)
    prior = labels()
    ok(cli("gmail-trash", *A, "--message-id", mid))
    check("D4 trashed", "TRASH" in labels())
    ok(cli("gmail-untrash", *A, "--message-id", mid))
    check("D4 untrash restores prior labels", labels() == prior,
          "%s vs %s" % (sorted(labels()), sorted(prior)))
    ok(cli("gmail-trash", *A, "--message-id", mid))
    for label in gm.users().labels().list(userId="me").execute()["labels"]:
        if label["name"].startswith("google-all-test"):
            gm.users().labels().delete(userId="me", id=label["id"]).execute()

    # ---------------- C: Drive ----------------------------------------------------
    dv = get_service("drive", "v3", account)
    scratch_name = "google-all-live-test-%s" % datetime.date.today().isoformat()
    s1 = ok(cli("drive-mkdir", *A, "--name", scratch_name))
    s2 = ok(cli("drive-mkdir", *A, "--name", scratch_name))
    check("C mkdir idempotent", s1["created"] and not s2["created"] and s1["id"] == s2["id"])
    S = s1["id"]
    doc = ok(cli("drive-upload", *A, "--file", docx, "--folder-id", S, "--convert"))
    check("C1 docx converted to Google Doc",
          doc["mimeType"] == "application/vnd.google-apps.document", doc["mimeType"])
    again = cli("drive-upload", *A, "--file", docx, "--folder-id", S, "--convert")
    check("C1 second upload refused", again["status"] == "error"
          and "already exists" in again["error"])
    src = ok(cli("drive-mkdir", *A, "--name", "src", "--parent-id", S))["id"]
    inner = ok(cli("drive-mkdir", *A, "--name", "inner", "--parent-id", src))["id"]
    ok(cli("drive-upload", *A, "--file", os.path.join(work, "logo.png"), "--folder-id", src))
    up_pdf = ok(cli("drive-upload", *A, "--file", pdf, "--folder-id", inner))
    cp = ok(cli("drive-copy", *A, "--file-id", src, "--folder-id", S, "--name", "src-copy",
                "--recursive"))
    check("C2 tree copied", cp["copied"] == 2 and cp["skipped"] == 0, str(cp))
    cp2 = ok(cli("drive-copy", *A, "--file-id", src, "--folder-id", S, "--name", "src-copy",
                 "--recursive"))
    check("C2 rerun skips all", cp2["copied"] == 0 and cp2["skipped"] == 2, str(cp2))
    ok(cli("drive-rename", *A, "--file-id", up_pdf["id"], "--name", "renamed.pdf"))
    ok(cli("drive-move", *A, "--file-id", up_pdf["id"], "--folder-id", src))
    meta = dv.files().get(fileId=up_pdf["id"], fields="name,parents").execute()
    check("C rename+move", meta["name"] == "renamed.pdf" and meta["parents"] == [src])
    ok(cli("drive-trash", *A, "--file-id", up_pdf["id"]))
    t = dv.files().get(fileId=up_pdf["id"], fields="trashed,parents").execute()
    ok(cli("drive-trash", *A, "--file-id", up_pdf["id"], "--restore"))
    r = dv.files().get(fileId=up_pdf["id"], fields="trashed,parents").execute()
    check("C3 trash then restore", t["trashed"] and not r["trashed"] and r["parents"] == [src])
    pdf2 = os.path.join(work, "test2.pdf")
    with open(pdf2, "wb") as fh:
        fh.write(b"%PDF-1.4 revision two\n")
    rev = cli("drive-update-content", *A, "--file-id", up_pdf["id"], "--file", pdf2)
    check("C update-content new revision", rev["status"] == "success"
          and rev["data"]["id"] == up_pdf["id"])
    native = cli("drive-update-content", *A, "--file-id", doc["id"], "--file", pdf2)
    check("C update-content refuses native doc", native["status"] == "error")

    dv.comments().create(fileId=doc["id"], body={"content": "Live test comment"},
                         fields="id").execute()
    cm = ok(cli("drive-comments", *A, "--file-id", doc["id"]))
    check("C4 comment listed", cm["count"] == 1
          and cm["comments"][0]["content"] == "Live test comment")
    direct = dv.comments().list(fileId=doc["id"], fields="comments(id, content)").execute()
    check("C4 matches the Drive API directly",
          [(c["id"], c["content"]) for c in direct.get("comments", [])]
          == [(c["id"], c["content"]) for c in cm["comments"]])
    ok(cli("drive-comment-reply", *A, "--file-id", doc["id"], "--comment-id",
           cm["comments"][0]["id"], "--content", "Resolved by live test", "--resolve"))
    open_c = ok(cli("drive-comments", *A, "--file-id", doc["id"]))
    all_c = ok(cli("drive-comments", *A, "--file-id", doc["id"], "--include-resolved"))
    check("C reply+resolve hides it by default", open_c["count"] == 0 and all_c["count"] == 1
          and all_c["comments"][0]["replies"][0]["content"] == "Resolved by live test")
    ok(cli("drive-trash", *A, "--file-id", S))

    failed = [n for n, passed, _ in RESULTS if not passed]
    print("\n%d checks, %d failed" % (len(RESULTS), len(failed)))
    print("KEPT for visual check in Gmail web: draft %s (subject '%s rich draft')"
          % (rich["draftId"], TAG))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
