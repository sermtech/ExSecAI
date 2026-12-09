"""
Email composition: turn a body (plain, HTML or Markdown) plus headers,
signature, quote, inline images and attachments into one MIME message.

Pure functions -- no Google API calls here. Callers fetch signatures and
reply context and pass them in. Every bad input raises before anything is sent.
"""

import html as html_lib
import mimetypes
import os
import re
from email.message import EmailMessage
from email.utils import make_msgid
from html.parser import HTMLParser
from urllib.parse import unquote

import css_inline
from markdown_it import MarkdownIt

# Gmail rejects messages whose attachments total more than 25 MB.
GMAIL_ATTACHMENT_LIMIT_BYTES = 25 * 1024 * 1024
# Gmail clips HTML bodies at roughly 102 KB; stay under it with margin.
HTML_SIZE_LIMIT_BYTES = 100 * 1024

BODY_FORMATS = ("plain", "html", "markdown")
STYLES = ("letter", "none")
EXTENSION_FORMATS = {".md": "markdown", ".markdown": "markdown", ".html": "html",
                     ".htm": "html", ".txt": "plain"}

LETTER_CSS = """
.email { font-family: Arial, Helvetica, sans-serif; font-size: 15px; line-height: 1.5;
         color: #222222; max-width: 640px; }
.email p { margin: 0 0 12px 0; }
.email h1 { font-size: 22px; margin: 18px 0 10px 0; }
.email h2 { font-size: 19px; margin: 16px 0 8px 0; }
.email h3 { font-size: 16px; margin: 14px 0 6px 0; }
.email ul, .email ol { margin: 0 0 12px 0; padding-left: 24px; }
.email li { margin: 0 0 4px 0; }
.email blockquote { margin: 0 0 12px 0; padding-left: 12px; border-left: 3px solid #cccccc;
                    color: #555555; }
.email table { border-collapse: collapse; margin: 0 0 12px 0; }
.email th, .email td { border: 1px solid #cccccc; padding: 6px 10px; text-align: left; }
.email th { background: #f3f3f3; }
.email code { font-family: Consolas, monospace; background: #f3f3f3; padding: 1px 4px; }
.email pre { background: #f3f3f3; padding: 10px; overflow-x: auto; }
.email a { color: #1a5fb4; }
.email img { max-width: 100%; }
"""

_BLOCK_TAGS = {"p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6",
               "blockquote", "pre", "table", "ul", "ol", "hr"}


# ---------------------------------------------------------------------------
# Body loading and rendering
# ---------------------------------------------------------------------------

def load_body(body=None, body_file=None, body_format=None):
    """Return (text, format) from exactly one of body / body_file.

    The format is the explicit one, else inferred from the file extension,
    else 'plain' for an inline body.
    """
    if (body is None) == (body_file is None):
        raise ValueError("Give exactly one of --body or --body-file.")
    if body_format is not None and body_format not in BODY_FORMATS:
        raise ValueError("--body-format must be one of: %s" % ", ".join(BODY_FORMATS))
    if body_file is not None:
        if not os.path.isfile(body_file):
            raise FileNotFoundError("Body file not found: %s" % body_file)
        with open(body_file, "r", encoding="utf-8") as fh:
            text = fh.read()
        if body_format is None:
            ext = os.path.splitext(body_file)[1].lower()
            if ext not in EXTENSION_FORMATS:
                raise ValueError(
                    "Cannot infer body format from extension %r; pass --body-format." % ext)
            body_format = EXTENSION_FORMATS[ext]
        return text, body_format
    return body, body_format or "plain"


def markdown_to_html(source, style="letter"):
    """Render Markdown to an email-ready HTML document with inlined CSS."""
    if style not in STYLES:
        raise ValueError("--style must be one of: %s" % ", ".join(STYLES))
    md = MarkdownIt("commonmark", {"html": True, "breaks": True}).enable("table")
    fragment = md.render(source)
    if style == "none":
        return "<html><body>%s</body></html>" % fragment
    doc = ("<html><head><style>%s</style></head><body><div class=\"email\">%s</div>"
           "</body></html>" % (LETTER_CSS, fragment))
    return css_inline.inline(doc)


class _TextExtractor(HTMLParser):
    """HTML to readable plain text that keeps paragraphs, bullets and links."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out = []
        self._skip = 0
        self._href = None
        self._link_text = []
        self._pre = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "head", "title"):
            self._skip += 1
        elif tag == "li":
            self.out.append("\n- ")
        elif tag == "br":
            self.out.append("\n")
        elif tag in _BLOCK_TAGS:
            self.out.append("\n\n")
        if tag == "pre":
            self._pre += 1
        if tag == "a":
            self._href = dict(attrs).get("href")
            self._link_text = []

    def handle_endtag(self, tag):
        if tag in ("script", "style", "head", "title"):
            self._skip = max(0, self._skip - 1)
        elif tag in _BLOCK_TAGS and tag not in ("br", "li"):
            self.out.append("\n\n")
        elif tag in ("td", "th"):
            self.out.append("  ")
        if tag == "pre":
            self._pre = max(0, self._pre - 1)
        if tag == "a" and self._href is not None:
            text = "".join(self._link_text).strip()
            href = self._href
            if href and not href.startswith("mailto:") and href != text:
                self.out.append(" (%s)" % href)
            self._href = None

    def handle_data(self, data):
        if self._skip:
            return
        if not self._pre:
            data = re.sub(r"\s+", " ", data)
        if self._href is not None:
            self._link_text.append(data)
        self.out.append(data)

    def text(self):
        raw = "".join(self.out)
        lines = [line.strip() for line in raw.split("\n")]
        joined = "\n".join(lines)
        joined = re.sub(r"\n{3,}", "\n\n", joined)
        return joined.strip() + "\n"


def html_to_text(html):
    """Convert HTML to plain text, preserving paragraph and line structure."""
    parser = _TextExtractor()
    parser.feed(html)
    parser.close()
    return parser.text()


def text_to_html(text):
    """Escape plain text into HTML with line breaks kept."""
    return html_lib.escape(text).replace("\n", "<br>\n")


# ---------------------------------------------------------------------------
# Signature and quote
# ---------------------------------------------------------------------------

def signature_html(signature):
    """Wrap a Gmail Send-As signature so Gmail recognises it as a signature."""
    return ('<div dir="ltr" class="gmail_signature" data-smartmail="gmail_signature">'
            "%s</div>" % signature)


def quote_parts(original):
    """Build (text_quote, html_quote) from an original message dict.

    original: {"date", "from", "text", "html"} -- html may be empty.
    """
    attribution = "On %s, %s wrote:" % (original["date"], original["from"])
    orig_text = original["text"] or html_to_text(original["html"])
    quoted = "\n".join("> " + line if line else ">" for line in orig_text.rstrip().split("\n"))
    text_quote = "%s\n%s\n" % (attribution, quoted)
    inner = original["html"] or text_to_html(orig_text)
    html_quote = (
        '<div class="gmail_quote"><div dir="ltr" class="gmail_attr">%s<br></div>'
        '<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;'
        'border-left:1px solid rgb(204,204,204);padding-left:1ex">%s</blockquote></div>'
        % (html_lib.escape(attribution), inner))
    return text_quote, html_quote


def _append_to_body(html, extra):
    """Insert extra HTML just before </body>, or at the end if there is none."""
    idx = html.lower().rfind("</body>")
    if idx == -1:
        return html + extra
    return html[:idx] + extra + html[idx:]


# ---------------------------------------------------------------------------
# Inline images and attachments
# ---------------------------------------------------------------------------

_IMG_SRC = re.compile(r'(<img\b[^>]*?\bsrc=)(["\'])(.*?)\2', re.IGNORECASE | re.DOTALL)


def _is_remote(src):
    return re.match(r"^(https?:|cid:|data:)", src, re.IGNORECASE) is not None


def embed_local_images(html, base_dir):
    """Replace local <img src> paths with cid: references.

    Returns (new_html, images) where images is a list of
    {"cid", "path", "data", "maintype", "subtype"}. A missing file raises.
    """
    images = []
    by_path = {}

    def repl(match):
        src = html_lib.unescape(match.group(3))
        if _is_remote(src):
            return match.group(0)
        path = unquote(src)
        if path.lower().startswith("file:///"):
            path = path[8:]
        if not os.path.isabs(path):
            path = os.path.join(base_dir, path)
        path = os.path.normpath(path)
        if path not in by_path:
            if not os.path.isfile(path):
                raise FileNotFoundError("Inline image not found: %s" % path)
            ctype, _ = mimetypes.guess_type(path)
            if not ctype or not ctype.startswith("image/"):
                raise ValueError("Inline image has no image MIME type: %s" % path)
            with open(path, "rb") as fh:
                data = fh.read()
            cid = make_msgid(domain="google-all")
            maintype, subtype = ctype.split("/", 1)
            images.append({"cid": cid, "path": path, "data": data,
                           "maintype": maintype, "subtype": subtype})
            by_path[path] = cid
        return '%s%scid:%s%s' % (match.group(1), match.group(2),
                                 by_path[path][1:-1], match.group(2))

    return _IMG_SRC.sub(repl, html), images


def read_attachments(paths):
    """Load local files as attachment dicts {"filename", "data", "ctype"}."""
    out = []
    for path in paths or []:
        if not os.path.isfile(path):
            raise FileNotFoundError("Attachment not found: %s" % path)
        with open(path, "rb") as fh:
            data = fh.read()
        ctype, encoding = mimetypes.guess_type(path)
        if ctype is None or encoding is not None:
            ctype = "application/octet-stream"
        out.append({"filename": os.path.basename(path), "data": data, "ctype": ctype})
    return out


# ---------------------------------------------------------------------------
# Message assembly
# ---------------------------------------------------------------------------

def render(body_text, body_format, style="letter", signature=None, quote=None,
           base_dir="."):
    """Turn a body into (text_part, html_part_or_None, inline_images).

    signature: Gmail Send-As signature HTML, or None.
    quote: dict from quote_parts input ({"date","from","text","html"}), or None.
    """
    if body_format not in BODY_FORMATS:
        raise ValueError("body format must be one of: %s" % ", ".join(BODY_FORMATS))

    if body_format == "plain":
        text = body_text
        if signature:
            text = text.rstrip("\n") + "\n\n" + html_to_text(signature)
        if quote:
            text = text.rstrip("\n") + "\n\n" + quote_parts(quote)[0]
        return text, None, []

    if body_format == "markdown":
        text = body_text
        html = markdown_to_html(body_text, style)
    else:
        html = body_text
        text = html_to_text(body_text)

    if signature:
        text = text.rstrip("\n") + "\n\n" + html_to_text(signature)
        html = _append_to_body(html, "<br>" + signature_html(signature))
    if quote:
        text_quote, html_quote = quote_parts(quote)
        text = text.rstrip("\n") + "\n\n" + text_quote
        html = _append_to_body(html, "<br>" + html_quote)

    html, images = embed_local_images(html, base_dir)
    size = len(html.encode("utf-8"))
    if size > HTML_SIZE_LIMIT_BYTES:
        raise ValueError(
            "HTML body is %d bytes, over the %d-byte limit (Gmail clips near 102 KB)."
            % (size, HTML_SIZE_LIMIT_BYTES))
    return text, html, images


def check_total_size(items):
    """Raise when attachment/inline-image bytes exceed Gmail's 25 MB limit."""
    total = sum(len(item["data"]) for item in items)
    if total > GMAIL_ATTACHMENT_LIMIT_BYTES:
        raise ValueError("Attachments total %d bytes, over Gmail's 25 MB limit." % total)


def add_attachments(msg, attachments):
    """Attach {"filename","data","ctype"} dicts to an EmailMessage."""
    for att in attachments:
        maintype, subtype = att["ctype"].split("/", 1)
        msg.add_attachment(att["data"], maintype=maintype, subtype=subtype,
                           filename=att["filename"])


def build_message(subject, text, html=None, images=None, attachments=None, to=None,
                  cc=None, bcc=None, from_email=None, in_reply_to=None,
                  references=None):
    """Assemble an EmailMessage.

    Structure: text/plain alone, or multipart/alternative(text, html) where the
    html becomes multipart/related when it has inline images; attachments wrap
    everything in multipart/mixed.
    """
    images = images or []
    attachments = attachments or []
    check_total_size(attachments + images)

    msg = EmailMessage()
    reply_subject = subject
    if in_reply_to and not subject.lower().startswith("re:"):
        reply_subject = "Re: %s" % subject
    msg["Subject"] = reply_subject
    if from_email:
        msg["From"] = from_email
    if to:
        msg["To"] = to
    if cc:
        msg["Cc"] = cc
    if bcc:
        msg["Bcc"] = bcc
    if in_reply_to:
        msg["In-Reply-To"] = in_reply_to
    if references:
        msg["References"] = references

    msg.set_content(text)
    if html is not None:
        msg.add_alternative(html, subtype="html")
        if images:
            html_part = msg.get_payload()[1]
            for img in images:
                html_part.add_related(img["data"], maintype=img["maintype"],
                                      subtype=img["subtype"], cid=img["cid"],
                                      disposition="inline")
    add_attachments(msg, attachments)
    return msg


def write_preview(msg, html, images, out_dir):
    """Write message.eml and, when there is HTML, preview.html with local image paths."""
    os.makedirs(out_dir, exist_ok=True)
    eml_path = os.path.join(out_dir, "message.eml")
    with open(eml_path, "wb") as fh:
        fh.write(msg.as_bytes())
    result = {"eml_path": os.path.abspath(eml_path)}
    if html is not None:
        preview = html
        for img in images:
            uri = "file:///" + img["path"].replace("\\", "/")
            preview = preview.replace("cid:%s" % img["cid"][1:-1], uri)
        html_path = os.path.join(out_dir, "preview.html")
        with open(html_path, "w", encoding="utf-8") as fh:
            fh.write(preview)
        result["preview_path"] = os.path.abspath(html_path)
    return result
