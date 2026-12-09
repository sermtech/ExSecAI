"""Option C (Drive write commands), offline against an in-memory fake Drive."""
import re
from unittest.mock import MagicMock

import pytest

from tools import drive

FOLDER = drive.FOLDER_MIME_TYPE


class FakeDrive:
    """Tiny in-memory Drive: files keyed by id with name, mimeType, parents, trashed."""

    def __init__(self):
        self.files_by_id = {"root": {"id": "root", "name": "My Drive", "mimeType": FOLDER,
                                     "parents": [], "trashed": False}}
        self.n = 0
        self.copies = 0

    def add(self, name, mime, parent):
        self.n += 1
        fid = "F%d" % self.n
        self.files_by_id[fid] = {"id": fid, "name": name, "mimeType": mime,
                                 "parents": [parent], "trashed": False}
        return fid

    def _req(self, value):
        req = MagicMock()
        req.execute.return_value = value
        return req

    def files(self):
        api = MagicMock()
        api.get.side_effect = lambda fileId, **kw: self._req(dict(self.files_by_id[fileId]))
        api.list.side_effect = self._list
        api.create.side_effect = self._create
        api.copy.side_effect = self._copy
        api.update.side_effect = self._update
        return api

    def _list(self, q, **kw):
        parent = re.search(r"'([^']+)' in parents", q).group(1)
        name = re.search(r"name = '((?:[^'\\]|\\.)*)'", q)
        name = name.group(1).replace("\\'", "'") if name else None
        out = [dict(f) for f in self.files_by_id.values()
               if parent in f["parents"] and not f["trashed"]
               and (name is None or f["name"] == name)
               and ("mimeType = '%s'" % FOLDER not in q or f["mimeType"] == FOLDER)]
        return self._req({"files": out})

    def _create(self, body, **kw):
        fid = self.add(body["name"], body.get("mimeType", "application/pdf"),
                       body["parents"][0])
        return self._req(dict(self.files_by_id[fid]))

    def _copy(self, fileId, body, **kw):
        self.copies += 1
        src = self.files_by_id[fileId]
        parent = body.get("parents", src["parents"])[0]
        fid = self.add(body.get("name", "Copy of " + src["name"]), src["mimeType"], parent)
        return self._req(dict(self.files_by_id[fid]))

    def _update(self, fileId, body=None, addParents=None, removeParents=None, **kw):
        f = self.files_by_id[fileId]
        if body:
            f.update(body)
        if addParents:
            f["parents"] = [addParents]
        return self._req(dict(f))


@pytest.fixture
def fd(monkeypatch):
    monkeypatch.setattr(drive, "MediaFileUpload", lambda *a, **k: "media")
    return FakeDrive()


def test_upload_convert_strips_extension_and_sets_native_type(fd, tmp_path):
    f = tmp_path / "Minutes.docx"
    f.write_bytes(b"PK")
    dest = fd.add("Board", FOLDER, "root")
    res = drive.upload_file(fd, str(f), folder_id=dest, convert=True)
    assert res["created"] and res["name"] == "Minutes"
    assert res["mimeType"] == drive.GOOGLE_DOC and res["parents"] == [dest]


def test_second_upload_errors_by_default_skip_and_new_work(fd, tmp_path):
    f = tmp_path / "a.pdf"
    f.write_bytes(b"%PDF")
    first = drive.upload_file(fd, str(f))
    with pytest.raises(ValueError, match="already exists"):
        drive.upload_file(fd, str(f))
    skipped = drive.upload_file(fd, str(f), if_exists="skip")
    assert skipped["created"] is False and skipped["id"] == first["id"]
    again = drive.upload_file(fd, str(f), if_exists="new")
    assert again["id"] != first["id"]


def test_convert_unsupported_type_is_error(fd, tmp_path):
    f = tmp_path / "a.pdf"
    f.write_bytes(b"%PDF")
    with pytest.raises(ValueError, match="Cannot convert"):
        drive.upload_file(fd, str(f), convert=True)


def test_mkdir_is_idempotent(fd):
    a = drive.make_folder(fd, "Photos")
    b = drive.make_folder(fd, "Photos")
    assert a["created"] and not b["created"] and a["id"] == b["id"]


def test_recursive_copy_reproduces_tree_and_rerun_skips(fd):
    src = fd.add("Set 1", FOLDER, "root")
    fd.add("a.jpg", "image/jpeg", src)
    sub = fd.add("sub", FOLDER, src)
    fd.add("b.jpg", "image/jpeg", sub)
    dest = fd.add("Archive", FOLDER, "root")

    res = drive.copy_file(fd, src, folder_id=dest, recursive=True)
    assert (res["copied"], res["skipped"], res["failed"]) == (2, 0, [])
    copied_root = fd.files_by_id[res["folder_id"]]
    assert copied_root["name"] == "Set 1" and copied_root["parents"] == [dest]
    names = sorted(f["name"] for f in fd.files_by_id.values())
    assert names.count("b.jpg") == 2 and names.count("sub") == 2

    again = drive.copy_file(fd, src, folder_id=dest, recursive=True)
    assert (again["copied"], again["skipped"]) == (0, 2)
    assert again["folder_id"] == res["folder_id"]


def test_folder_copy_requires_recursive(fd):
    src = fd.add("Set", FOLDER, "root")
    with pytest.raises(ValueError, match="--recursive"):
        drive.copy_file(fd, src)


def test_trash_and_restore(fd):
    fid = fd.add("x.pdf", "application/pdf", "root")
    drive.trash_file(fd, fid)
    assert fd.files_by_id[fid]["trashed"] is True
    drive.trash_file(fd, fid, restore=True)
    assert fd.files_by_id[fid]["trashed"] is False and fd.files_by_id[fid]["parents"] == ["root"]


def test_move_replaces_parents(fd):
    fid = fd.add("x.pdf", "application/pdf", "root")
    dest = fd.add("Dest", FOLDER, "root")
    drive.move_file(fd, fid, dest)
    assert fd.files_by_id[fid]["parents"] == [dest]


def test_query_quoting_handles_apostrophes(fd, tmp_path):
    f = tmp_path / "O'Brien.pdf"
    f.write_bytes(b"%PDF")
    drive.upload_file(fd, str(f))
    with pytest.raises(ValueError, match="already exists"):
        drive.upload_file(fd, str(f))
