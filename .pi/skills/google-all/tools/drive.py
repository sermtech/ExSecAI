"""
Google Drive tool functions for the google-all skill.

Plain synchronous functions. Each takes a Drive API service object as first parameter.
No async, no decorators, no fallbacks. Fail fast on errors.
"""

import io
import logging
import mimetypes
import os
import re
import time

from googleapiclient.errors import HttpError
from googleapiclient.http import MediaFileUpload, MediaIoBaseDownload, MediaIoBaseUpload

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

SHORTCUT_MIME_TYPE = "application/vnd.google-apps.shortcut"
FOLDER_MIME_TYPE = "application/vnd.google-apps.folder"

VALID_SHARE_ROLES = {"reader", "commenter", "writer"}
VALID_SHARE_TYPES = {"user", "group", "domain", "anyone"}

DRIVE_QUERY_PATTERNS = [
    re.compile(r'\b\w+\s*(=|!=|>|<)\s*[\'"].*?[\'"]', re.IGNORECASE),
    re.compile(r"\b\w+\s*(=|!=|>|<)\s*\d+", re.IGNORECASE),
    re.compile(r"\bcontains\b", re.IGNORECASE),
    re.compile(r"\bin\s+parents\b", re.IGNORECASE),
    re.compile(r"\btrashed\s*=\s*(true|false)\b", re.IGNORECASE),
    re.compile(r"\bstarred\s*=\s*(true|false)\b", re.IGNORECASE),
    re.compile(r'[\'"][^\'"]+[\'"]\s+in\s+parents', re.IGNORECASE),
    re.compile(r"\bfullText\s+contains\b", re.IGNORECASE),
    re.compile(r"\bname\s*(=|contains)\b", re.IGNORECASE),
    re.compile(r"\bmimeType\s*(=|!=)\b", re.IGNORECASE),
]

EXPORT_MIME_MAP = {
    "application/vnd.google-apps.document": "text/plain",
    "application/vnd.google-apps.spreadsheet": "text/csv",
    "application/vnd.google-apps.presentation": "text/plain",
}

GOOGLE_NATIVE_PREFIX = "application/vnd.google-apps"

# Named export formats -> (export mimeType, file extension).
EXPORT_FORMAT_MIME = {
    "pdf": ("application/pdf", ".pdf"),
    "docx": (
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".docx",
    ),
    "xlsx": (
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ".xlsx",
    ),
    "pptx": (
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        ".pptx",
    ),
    "csv": ("text/csv", ".csv"),
    "txt": ("text/plain", ".txt"),
}

# Sensible default export format per Google-native mimeType.
NATIVE_DEFAULT_EXPORT = {
    "application/vnd.google-apps.document": "docx",
    "application/vnd.google-apps.spreadsheet": "xlsx",
    "application/vnd.google-apps.presentation": "pptx",
    "application/vnd.google-apps.drawing": "pdf",
}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _resolve_drive_item(service, file_id, extra_fields=None, max_depth=5):
    """Resolve a Drive shortcut to its real target. Returns (resolved_id, metadata)."""
    base_fields = "id, mimeType, shortcutDetails(targetId, targetMimeType)"
    fields = base_fields
    if extra_fields:
        fields = "%s, %s" % (base_fields, extra_fields)

    current_id = file_id
    depth = 0
    while True:
        metadata = (
            service.files()
            .get(fileId=current_id, fields=fields, supportsAllDrives=True)
            .execute()
        )
        mime_type = metadata.get("mimeType", "")
        if mime_type != SHORTCUT_MIME_TYPE:
            return current_id, metadata

        shortcut_details = metadata.get("shortcutDetails") or {}
        target_id = shortcut_details.get("targetId")
        if not target_id:
            raise RuntimeError("Shortcut '%s' is missing target details." % current_id)

        depth += 1
        if depth > max_depth:
            raise RuntimeError(
                "Shortcut resolution exceeded %d hops starting from '%s'."
                % (max_depth, file_id)
            )
        current_id = target_id


def _resolve_folder_id(service, folder_id, max_depth=5):
    """Resolve a folder ID (possibly a shortcut) and verify it is a folder."""
    resolved_id, metadata = _resolve_drive_item(service, folder_id, max_depth=max_depth)
    mime_type = metadata.get("mimeType", "")
    if mime_type != FOLDER_MIME_TYPE:
        raise RuntimeError(
            "Resolved ID '%s' (from '%s') is not a folder; mimeType=%s."
            % (resolved_id, folder_id, mime_type)
        )
    return resolved_id


def _build_drive_list_params(
    query,
    page_size,
    drive_id=None,
    include_items_from_all_drives=True,
    corpora=None,
):
    """Build common list parameters for Drive API calls."""
    list_params = {
        "q": query,
        "pageSize": page_size,
        "fields": "nextPageToken, files(id, name, mimeType, webViewLink, modifiedTime, size)",
        "supportsAllDrives": True,
        "includeItemsFromAllDrives": include_items_from_all_drives,
    }
    if drive_id:
        list_params["driveId"] = drive_id
        list_params["corpora"] = corpora if corpora else "drive"
    elif corpora:
        list_params["corpora"] = corpora
    return list_params


def _format_permission_info(permission):
    """Format a permission object for display."""
    perm_type = permission.get("type", "unknown")
    role = permission.get("role", "unknown")
    perm_id = permission.get("id", "")

    if perm_type == "anyone":
        base = "Anyone with the link (%s) [id: %s]" % (role, perm_id)
    elif perm_type == "user":
        email = permission.get("emailAddress", "unknown")
        base = "User: %s (%s) [id: %s]" % (email, role, perm_id)
    elif perm_type == "group":
        email = permission.get("emailAddress", "unknown")
        base = "Group: %s (%s) [id: %s]" % (email, role, perm_id)
    elif perm_type == "domain":
        domain = permission.get("domain", "unknown")
        base = "Domain: %s (%s) [id: %s]" % (domain, role, perm_id)
    else:
        base = "%s (%s) [id: %s]" % (perm_type, role, perm_id)

    extras = []
    if permission.get("expirationTime"):
        extras.append("expires: %s" % permission["expirationTime"])
    if extras:
        return "%s | %s" % (base, ", ".join(extras))
    return base


# ---------------------------------------------------------------------------
# Tool functions
# ---------------------------------------------------------------------------

def search_files(service, query, max_results=10):
    """
    Search files in Google Drive by query string.

    Args:
        service: Google Drive API service object.
        query: Search query string. Supports Drive search operators or free text.
        max_results: Maximum number of files to return. Defaults to 10.

    Returns:
        dict with keys: 'files' (list of file dicts), 'count' (int), 'query' (str).
    """
    is_structured = any(pattern.search(query) for pattern in DRIVE_QUERY_PATTERNS)

    if is_structured:
        final_query = query
    else:
        escaped_query = query.replace("'", "\\'")
        final_query = "fullText contains '%s'" % escaped_query

    list_params = _build_drive_list_params(
        query=final_query,
        page_size=max_results,
    )

    results = service.files().list(**list_params).execute()
    files = results.get("files", [])

    output = []
    for item in files:
        output.append({
            "id": item["id"],
            "name": item["name"],
            "mimeType": item["mimeType"],
            "size": item.get("size"),
            "modifiedTime": item.get("modifiedTime"),
            "webViewLink": item.get("webViewLink"),
        })

    return {
        "files": output,
        "count": len(output),
        "query": query,
    }


def list_files(service, folder_id=None, max_results=20):
    """
    List files and folders in a Drive folder.

    Args:
        service: Google Drive API service object.
        folder_id: The ID of the folder to list. Defaults to 'root'.
        max_results: Maximum number of items to return. Defaults to 20.

    Returns:
        dict with keys: 'files' (list of file dicts), 'count' (int), 'folder_id' (str).
    """
    if folder_id is None:
        folder_id = "root"

    resolved_folder_id = folder_id
    if folder_id != "root":
        resolved_folder_id = _resolve_folder_id(service, folder_id)

    final_query = "'%s' in parents and trashed=false" % resolved_folder_id

    list_params = _build_drive_list_params(
        query=final_query,
        page_size=max_results,
    )

    results = service.files().list(**list_params).execute()
    files = results.get("files", [])

    output = []
    for item in files:
        output.append({
            "id": item["id"],
            "name": item["name"],
            "mimeType": item["mimeType"],
            "size": item.get("size"),
            "modifiedTime": item.get("modifiedTime"),
            "webViewLink": item.get("webViewLink"),
        })

    return {
        "files": output,
        "count": len(output),
        "folder_id": folder_id,
    }


def get_file_content(service, file_id):
    """
    Get the content and metadata of a Drive file.

    For Google Docs/Sheets/Slides, exports as text/CSV.
    For other files, downloads and attempts UTF-8 decode.

    Args:
        service: Google Drive API service object.
        file_id: The Drive file ID.

    Returns:
        dict with keys: 'file_id', 'name', 'mimeType', 'webViewLink', 'content'.
    """
    resolved_id, file_metadata = _resolve_drive_item(
        service, file_id, extra_fields="name, webViewLink"
    )
    file_id = resolved_id
    mime_type = file_metadata.get("mimeType", "")
    file_name = file_metadata.get("name", "Unknown File")
    web_view_link = file_metadata.get("webViewLink", "")

    export_mime_type = EXPORT_MIME_MAP.get(mime_type)

    if export_mime_type:
        request_obj = service.files().export_media(
            fileId=file_id, mimeType=export_mime_type
        )
    else:
        request_obj = service.files().get_media(fileId=file_id)

    fh = io.BytesIO()
    downloader = MediaIoBaseDownload(fh, request_obj)
    done = False
    while not done:
        _status, done = downloader.next_chunk()

    file_bytes = fh.getvalue()

    try:
        content = file_bytes.decode("utf-8")
    except UnicodeDecodeError:
        content = (
            "[Binary or unsupported encoding for mimeType '%s' - %d bytes]"
            % (mime_type, len(file_bytes))
        )

    return {
        "file_id": file_id,
        "name": file_name,
        "mimeType": mime_type,
        "webViewLink": web_view_link,
        "content": content,
    }


def download_file(service, file_id, output_path=None, output_dir=None,
                  export_format=None):
    """
    Download a Drive file (binary) or export a Google-native file to disk.

    For Google-native types (Docs/Sheets/Slides/Drawings) the file is exported
    via export_media using either the requested export_format or a sensible
    default for that type. For all other files the raw bytes are downloaded
    via get_media. Bytes are streamed to a real file handle, never decoded.

    Args:
        service: Google Drive API service object.
        file_id: The Drive file ID.
        output_path: Exact local path to write to (optional).
        output_dir: Directory to write into using the Drive name (optional).
        export_format: Named export format for Google-native files
            (pdf, docx, xlsx, pptx, csv, txt).

    Returns:
        dict with keys: saved_path, name, mimeType, size_bytes.
    """
    if not output_path and not output_dir:
        raise ValueError(
            "Provide at least one of output_path or output_dir."
        )

    resolved_id, file_metadata = _resolve_drive_item(
        service, file_id, extra_fields="name"
    )
    resolved_file_id = resolved_id
    mime_type = file_metadata.get("mimeType", "")
    file_name = file_metadata.get("name", "download")

    is_native = mime_type.startswith(GOOGLE_NATIVE_PREFIX)

    if is_native:
        if export_format:
            fmt = export_format.lower()
        else:
            fmt = NATIVE_DEFAULT_EXPORT.get(mime_type)
            if fmt is None:
                raise RuntimeError(
                    "No default export format for native mimeType '%s'; "
                    "pass --export-format." % mime_type
                )
        if fmt not in EXPORT_FORMAT_MIME:
            raise ValueError(
                "Unsupported export format '%s'. Valid: %s"
                % (fmt, ", ".join(sorted(EXPORT_FORMAT_MIME)))
            )
        export_mime, extension = EXPORT_FORMAT_MIME[fmt]
        request_obj = service.files().export_media(
            fileId=resolved_file_id, mimeType=export_mime
        )
    else:
        if export_format:
            raise ValueError(
                "export_format only applies to Google-native files; "
                "mimeType '%s' is downloaded as-is." % mime_type
            )
        extension = ""
        request_obj = service.files().get_media(fileId=resolved_file_id)

    # Determine the output path.
    if output_path:
        final_path = output_path
    else:
        safe_name = os.path.basename(file_name.replace("\\", "/")) or "download"
        if is_native:
            if not safe_name.lower().endswith(extension):
                safe_name = safe_name + extension
        elif not os.path.splitext(safe_name)[1]:
            guessed = mimetypes.guess_extension(mime_type)
            if guessed:
                safe_name = safe_name + guessed
        final_path = os.path.join(output_dir, safe_name)

    parent_dir = os.path.dirname(os.path.abspath(final_path))
    os.makedirs(parent_dir, exist_ok=True)

    with open(final_path, "wb") as handle:
        downloader = MediaIoBaseDownload(handle, request_obj)
        done = False
        while not done:
            _status, done = downloader.next_chunk()

    size_bytes = os.path.getsize(final_path)

    return {
        "saved_path": os.path.abspath(final_path),
        "name": file_name,
        "mimeType": mime_type,
        "size_bytes": size_bytes,
    }


def share_file(service, file_id, email, role="reader"):
    """
    Share a Drive file with a user.

    Args:
        service: Google Drive API service object.
        file_id: The Drive file ID to share.
        email: Email address of the person to share with.
        role: Permission role - 'reader', 'commenter', or 'writer'. Defaults to 'reader'.

    Returns:
        dict with keys: 'file_id', 'file_name', 'shared_with', 'role', 'permission_id', 'webViewLink'.
    """
    if role not in VALID_SHARE_ROLES:
        raise ValueError(
            "Invalid role '%s'. Must be one of: %s"
            % (role, ", ".join(sorted(VALID_SHARE_ROLES)))
        )

    resolved_id, file_metadata = _resolve_drive_item(
        service, file_id, extra_fields="name, webViewLink"
    )
    file_id = resolved_id
    file_name = file_metadata.get("name", "Unknown")
    web_view_link = file_metadata.get("webViewLink", "")

    permission_body = {
        "type": "user",
        "role": role,
        "emailAddress": email,
    }

    created_permission = (
        service.permissions()
        .create(
            fileId=file_id,
            body=permission_body,
            supportsAllDrives=True,
            sendNotificationEmail=True,
            fields="id, type, role, emailAddress",
        )
        .execute()
    )

    return {
        "file_id": file_id,
        "file_name": file_name,
        "shared_with": email,
        "role": role,
        "permission_id": created_permission.get("id", ""),
        "webViewLink": web_view_link,
    }


# ---------------------------------------------------------------------------
# Write commands: upload, revise, folders, copy, move, rename, trash, comments
# ---------------------------------------------------------------------------

FILE_FIELDS = "id, name, mimeType, webViewLink, parents"
GOOGLE_DOC = "application/vnd.google-apps.document"
GOOGLE_SHEET = "application/vnd.google-apps.spreadsheet"
GOOGLE_SLIDES = "application/vnd.google-apps.presentation"
CONVERT_TARGETS = {
    ".docx": GOOGLE_DOC,
    ".xlsx": GOOGLE_SHEET,
    ".csv": GOOGLE_SHEET,
    ".pptx": GOOGLE_SLIDES,
}
IF_EXISTS_CHOICES = ("error", "skip", "new")
# HTTP statuses worth retrying during a long recursive copy.
TRANSIENT_STATUSES = {429, 500, 502, 503, 504}


def _quote_query(value):
    """Quote a string for a Drive query, escaping backslashes and single quotes."""
    return "'%s'" % value.replace("\\", "\\\\").replace("'", "\\'")


def _children_named(service, parent_id, name, folders_only=False):
    """Return non-trashed items called name directly inside parent_id."""
    q = "name = %s and %s in parents and trashed = false" % (
        _quote_query(name), _quote_query(parent_id))
    if folders_only:
        q += " and mimeType = '%s'" % FOLDER_MIME_TYPE
    response = service.files().list(
        q=q, fields="files(%s)" % FILE_FIELDS, pageSize=10,
        supportsAllDrives=True, includeItemsFromAllDrives=True).execute()
    return response.get("files", [])


def _list_children(service, parent_id):
    """All non-trashed children of a folder, following pagination."""
    out, token = [], None
    while True:
        response = service.files().list(
            q="%s in parents and trashed = false" % _quote_query(parent_id),
            fields="nextPageToken, files(id, name, mimeType)", pageSize=1000,
            pageToken=token, supportsAllDrives=True,
            includeItemsFromAllDrives=True).execute()
        out.extend(response.get("files", []))
        token = response.get("nextPageToken")
        if not token:
            return out


def _local_mime(path):
    ctype, encoding = mimetypes.guess_type(path)
    if ctype is None or encoding is not None:
        return "application/octet-stream"
    return ctype


def upload_file(service, path, folder_id=None, name=None, convert=False,
                if_exists="error"):
    """
    Upload a local file. With convert, Office/CSV files become Google-native.
    if_exists: 'error' (default), 'skip' (return the existing file) or 'new'
    (upload anyway; Drive allows duplicate names).
    """
    if not os.path.isfile(path):
        raise FileNotFoundError("File not found: %s" % path)
    if if_exists not in IF_EXISTS_CHOICES:
        raise ValueError("--if-exists must be one of: %s" % ", ".join(IF_EXISTS_CHOICES))
    ext = os.path.splitext(path)[1].lower()
    meta = {}
    if convert:
        if ext not in CONVERT_TARGETS:
            raise ValueError("Cannot convert %s files; convertible: %s"
                             % (ext or "extension-less", ", ".join(sorted(CONVERT_TARGETS))))
        meta["mimeType"] = CONVERT_TARGETS[ext]
        name = name or os.path.splitext(os.path.basename(path))[0]
    name = name or os.path.basename(path)
    parent = _resolve_folder_id(service, folder_id) if folder_id else "root"

    existing = _children_named(service, parent, name)
    if existing and if_exists == "error":
        raise ValueError(
            "'%s' already exists in that folder (id %s). Use --if-exists skip|new, "
            "or drive-update-content to replace its content." % (name, existing[0]["id"]))
    if existing and if_exists == "skip":
        return dict(existing[0], created=False)

    meta.update({"name": name, "parents": [parent]})
    media = MediaFileUpload(path, mimetype=_local_mime(path), resumable=True)
    created = service.files().create(body=meta, media_body=media, fields=FILE_FIELDS,
                                     supportsAllDrives=True).execute()
    return dict(created, created=True)


def update_file_content(service, file_id, path):
    """Upload a new revision of an existing (non Google-native) file."""
    if not os.path.isfile(path):
        raise FileNotFoundError("File not found: %s" % path)
    resolved_id, meta = _resolve_drive_item(service, file_id, extra_fields="name")
    if meta.get("mimeType", "").startswith(GOOGLE_NATIVE_PREFIX):
        raise ValueError("%s is a Google-native file (%s); its content cannot be replaced "
                         "by upload." % (meta.get("name"), meta.get("mimeType")))
    media = MediaFileUpload(path, mimetype=_local_mime(path), resumable=True)
    return service.files().update(fileId=resolved_id, media_body=media,
                                  fields=FILE_FIELDS + ", modifiedTime, size",
                                  supportsAllDrives=True).execute()


def make_folder(service, name, parent_id=None):
    """Create a folder, or return the existing one of that name (created=False)."""
    parent = _resolve_folder_id(service, parent_id) if parent_id else "root"
    existing = _children_named(service, parent, name, folders_only=True)
    if existing:
        return dict(existing[0], created=False)
    folder = service.files().create(
        body={"name": name, "mimeType": FOLDER_MIME_TYPE, "parents": [parent]},
        fields=FILE_FIELDS, supportsAllDrives=True).execute()
    return dict(folder, created=True)


def _copy_with_retry(service, file_id, body, attempts=4):
    for attempt in range(attempts):
        try:
            return service.files().copy(fileId=file_id, body=body, fields="id",
                                        supportsAllDrives=True).execute()
        except HttpError as exc:
            if exc.resp.status not in TRANSIENT_STATUSES or attempt == attempts - 1:
                raise
            time.sleep(2 ** attempt)


def _copy_tree(service, src_id, dst_id, counts):
    have = {f["name"] for f in _list_children(service, dst_id)}
    for item in _list_children(service, src_id):
        if item["mimeType"] == FOLDER_MIME_TYPE:
            sub = make_folder(service, item["name"], dst_id)["id"]
            _copy_tree(service, item["id"], sub, counts)
            continue
        if item["name"] in have:
            counts["skipped"] += 1
            continue
        try:
            _copy_with_retry(service, item["id"], {"name": item["name"], "parents": [dst_id]})
            counts["copied"] += 1
        except HttpError as exc:
            counts["failed"].append({"id": item["id"], "name": item["name"],
                                     "error": str(exc)[:200]})


def copy_file(service, file_id, name=None, folder_id=None, recursive=False):
    """
    Copy a file, or with recursive a whole folder tree. A tree copy skips names
    already present at the destination, so a rerun resumes; any failure raises
    with the list of failed files.
    """
    resolved_id, meta = _resolve_drive_item(service, file_id, extra_fields="name, parents")
    dest_parent = _resolve_folder_id(service, folder_id) if folder_id else None

    if meta.get("mimeType") != FOLDER_MIME_TYPE:
        if recursive:
            raise ValueError("--recursive is only for folders.")
        body = {}
        if name:
            body["name"] = name
        if dest_parent:
            body["parents"] = [dest_parent]
        return service.files().copy(fileId=resolved_id, body=body, fields=FILE_FIELDS,
                                    supportsAllDrives=True).execute()

    if not recursive:
        raise ValueError("'%s' is a folder; pass --recursive to copy its tree."
                         % meta.get("name"))
    parent = dest_parent or (meta.get("parents") or ["root"])[0]
    root = make_folder(service, name or meta["name"], parent)
    counts = {"copied": 0, "skipped": 0, "failed": []}
    _copy_tree(service, resolved_id, root["id"], counts)
    result = {"folder_id": root["id"], "webViewLink": root.get("webViewLink"),
              "copied": counts["copied"], "skipped": counts["skipped"],
              "failed": counts["failed"]}
    if counts["failed"]:
        raise RuntimeError("Copy finished with %d failure(s): %s"
                           % (len(counts["failed"]), result))
    return result


def move_file(service, file_id, folder_id):
    """Move a file or folder into another folder (replaces all parents)."""
    resolved_id, meta = _resolve_drive_item(service, file_id, extra_fields="parents")
    target = _resolve_folder_id(service, folder_id)
    return service.files().update(
        fileId=resolved_id, addParents=target,
        removeParents=",".join(meta.get("parents") or []),
        fields=FILE_FIELDS, supportsAllDrives=True).execute()


def rename_file(service, file_id, name):
    """Rename a file or folder."""
    return service.files().update(fileId=file_id, body={"name": name},
                                  fields=FILE_FIELDS, supportsAllDrives=True).execute()


def trash_file(service, file_id, restore=False):
    """Move a file to Drive's trash, or restore it. Never deletes permanently."""
    return service.files().update(fileId=file_id, body={"trashed": not restore},
                                  fields=FILE_FIELDS + ", trashed",
                                  supportsAllDrives=True).execute()


def list_comments(service, file_id, include_resolved=False):
    """List comments with their replies. Resolved threads only on request."""
    out, token = [], None
    while True:
        response = service.comments().list(
            fileId=file_id,
            fields=("nextPageToken, comments(id, author/displayName, createdTime, "
                    "modifiedTime, resolved, quotedFileContent/value, content, "
                    "replies(id, author/displayName, createdTime, content, action))"),
            pageSize=100, includeDeleted=False, pageToken=token).execute()
        out.extend(response.get("comments", []))
        token = response.get("nextPageToken")
        if not token:
            break
    if not include_resolved:
        out = [c for c in out if not c.get("resolved")]
    return {"comments": out, "count": len(out)}


def reply_comment(service, file_id, comment_id, content, resolve=False):
    """Reply to a comment, optionally resolving it."""
    body = {"content": content}
    if resolve:
        body["action"] = "resolve"
    return service.replies().create(fileId=file_id, commentId=comment_id, body=body,
                                    fields="id, content, action, createdTime").execute()
