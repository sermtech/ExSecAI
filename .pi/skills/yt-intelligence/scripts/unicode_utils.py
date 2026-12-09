"""Unicode and Windows compatibility utilities for yt-intelligence skill."""
import sys
import html


def setup_windows_utf8():
    """Configure Windows console for UTF-8 output.

    Call this at the start of any CLI entry point on Windows.
    """
    if sys.platform == 'win32':
        import codecs
        sys.stdout = codecs.getwriter('utf-8')(sys.stdout.buffer)
        sys.stderr = codecs.getwriter('utf-8')(sys.stderr.buffer)


def escape_for_pdf(text):
    """Escape special characters for ReportLab PDF generation.

    Handles:
    1. HTML entities (&, <, >, quotes)
    2. Unicode characters that cause ReportLab issues
    3. Returns safe text for PDF rendering
    """
    if not text:
        return ""

    # First escape HTML entities
    text = html.escape(text, quote=True)

    # Replace problematic Unicode characters with ASCII equivalents
    unicode_replacements = {
        '\u2018': "'",   # Left single quote
        '\u2019': "'",   # Right single quote
        '\u201c': '"',   # Left double quote
        '\u201d': '"',   # Right double quote
        '\u2013': '-',   # En dash
        '\u2014': '--',  # Em dash
        '\u2026': '...',  # Ellipsis
        '\u00a0': ' ',   # Non-breaking space
        '\u200b': '',    # Zero-width space
        '\ufeff': '',    # BOM
    }

    for unicode_char, replacement in unicode_replacements.items():
        text = text.replace(unicode_char, replacement)

    return text
