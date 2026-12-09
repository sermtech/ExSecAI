"""Filename generation utilities for yt-intelligence skill."""
import re
from typing import Optional


def generate_author_title_filename(
    title: str,
    channel_name: Optional[str] = None,
    extension: str = "pdf",
    max_length: int = 100
) -> str:
    """
    Generate filename in 'Author - Title.ext' format.

    Args:
        title: Video title
        channel_name: Channel/author name (None -> 'Unknown Author')
        extension: File extension without dot (e.g., 'pdf', 'md', 'txt')
        max_length: Max chars for base filename (excluding extension)

    Returns:
        Sanitized filename like 'Alex Hormozi - Video Title.pdf'

    Length Distribution:
        - Author: ~30% of max_length (min 15 chars)
        - Separator: 3 chars ' - '
        - Title: remaining space
    """
    # Handle missing/empty channel name
    author = channel_name.strip() if channel_name and channel_name.strip() else "Unknown Author"
    title = title.strip() if title else "Untitled"

    # Strip leading dots from extension to avoid double dots
    extension = extension.lstrip('.')

    # Sanitize: remove filesystem-unsafe characters and control characters
    forbidden_chars = r'[<>:"/\\|?*\x00-\x1f]'
    author = re.sub(forbidden_chars, '', author).strip()
    title = re.sub(forbidden_chars, '', title).strip()

    # Handle empty author/title after sanitization
    if not author:
        author = "Unknown Author"
    if not title:
        title = "Untitled"

    # Calculate length distribution
    separator = " - "
    separator_len = len(separator)

    available = max_length - separator_len

    # Author gets ~30% (minimum 15 chars if available)
    author_max = max(15, int(available * 0.3))
    title_max = available - min(len(author), author_max)

    # Truncate if needed
    author_part = author[:author_max].strip()
    title_part = title[:title_max].strip()

    # Build filename
    base = f"{author_part}{separator}{title_part}"

    return f"{base}.{extension}"
