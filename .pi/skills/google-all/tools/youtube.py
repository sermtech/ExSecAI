"""
YouTube tool functions for the google-all skill.

Plain synchronous functions. Each takes a YouTube API service object as first parameter.
No async, no decorators, no fallbacks. Fail fast on errors.
"""

import logging

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Tool functions
# ---------------------------------------------------------------------------

def list_playlists(service, max_results=50):
    """
    List playlists owned by the authenticated user.

    Args:
        service: YouTube Data API v3 service object.
        max_results: Maximum number of playlists to return. Defaults to 50.

    Returns:
        dict with keys: 'playlists' (list of playlist dicts), 'count' (int).
    """
    playlists = []
    next_page_token = None

    while len(playlists) < max_results:
        params = {
            "part": "snippet,contentDetails",
            "mine": True,
            "maxResults": min(50, max_results - len(playlists)),
        }
        if next_page_token:
            params["pageToken"] = next_page_token

        result = service.playlists().list(**params).execute()
        items = result.get("items", [])

        for item in items:
            snippet = item.get("snippet", {})
            content_details = item.get("contentDetails", {})
            playlists.append({
                "id": item["id"],
                "title": snippet.get("title", ""),
                "description": snippet.get("description", ""),
                "item_count": content_details.get("itemCount", 0),
                "published_at": snippet.get("publishedAt"),
                "thumbnail": (snippet.get("thumbnails", {}).get("default", {}) or {}).get("url"),
            })

        next_page_token = result.get("nextPageToken")
        if not next_page_token:
            break

    return {
        "playlists": playlists,
        "count": len(playlists),
    }


def get_playlist(service, playlist_id):
    """
    Get metadata for a specific playlist.

    Args:
        service: YouTube Data API v3 service object.
        playlist_id: The playlist ID.

    Returns:
        dict with playlist metadata.
    """
    result = service.playlists().list(
        part="snippet,contentDetails",
        id=playlist_id,
    ).execute()

    items = result.get("items", [])
    if not items:
        raise ValueError("Playlist not found: %s" % playlist_id)

    item = items[0]
    snippet = item.get("snippet", {})
    content_details = item.get("contentDetails", {})

    return {
        "id": item["id"],
        "title": snippet.get("title", ""),
        "description": snippet.get("description", ""),
        "item_count": content_details.get("itemCount", 0),
        "published_at": snippet.get("publishedAt"),
        "channel_title": snippet.get("channelTitle", ""),
        "thumbnail": (snippet.get("thumbnails", {}).get("default", {}) or {}).get("url"),
    }


def get_playlist_items(service, playlist_id, max_results=None):
    """
    Get all items from a playlist, paginating through all pages.

    Args:
        service: YouTube Data API v3 service object.
        playlist_id: The playlist ID.
        max_results: Maximum number of items to return. None means fetch all.

    Returns:
        dict with keys: 'playlist_id' (str), 'items' (list), 'count' (int),
        'fetched_all' (bool -- False if max_results cut it short).
    """
    items = []
    next_page_token = None
    page_size = 50  # YouTube API max per page

    while True:
        if max_results is not None and len(items) >= max_results:
            break

        fetch_count = page_size
        if max_results is not None:
            fetch_count = min(page_size, max_results - len(items))

        params = {
            "part": "snippet,contentDetails",
            "playlistId": playlist_id,
            "maxResults": fetch_count,
        }
        if next_page_token:
            params["pageToken"] = next_page_token

        result = service.playlistItems().list(**params).execute()
        page_items = result.get("items", [])

        for item in page_items:
            snippet = item.get("snippet", {})
            resource = snippet.get("resourceId", {})
            content_details = item.get("contentDetails", {})
            items.append({
                "position": snippet.get("position", len(items)),
                "video_id": resource.get("videoId", ""),
                "title": snippet.get("title", ""),
                "description": snippet.get("description", ""),
                "published_at": snippet.get("publishedAt"),
                "video_published_at": content_details.get("videoPublishedAt"),
                "thumbnail": (snippet.get("thumbnails", {}).get("default", {}) or {}).get("url"),
            })

        next_page_token = result.get("nextPageToken")
        if not next_page_token:
            break

    fetched_all = max_results is None or len(items) < max_results

    return {
        "playlist_id": playlist_id,
        "items": items,
        "count": len(items),
        "fetched_all": fetched_all,
    }


def remove_playlist_item(service, playlist_id, video_id):
    """
    Remove a video from a playlist the authenticated user OWNS.

    The Data API deletes by playlistItem id (not video id), so this pages through
    the playlist to find the item whose contentDetails.videoId matches, then
    deletes it. Fails fast if the video is not in the playlist. A 403 from the
    API means the playlist is not owned by this account (or the token lacks the
    youtube.force-ssl write scope) -- the caller surfaces that verbatim.

    Args:
        service: YouTube Data API v3 service object.
        playlist_id: The playlist ID (must be owned by the account).
        video_id: The video ID to remove.

    Returns:
        dict: {'removed': True, 'playlist_item_id': str, 'video_id': str}
    """
    next_page_token = None
    while True:
        params = {
            "part": "contentDetails",
            "playlistId": playlist_id,
            "maxResults": 50,
        }
        if next_page_token:
            params["pageToken"] = next_page_token

        result = service.playlistItems().list(**params).execute()
        for item in result.get("items", []):
            vid = (item.get("contentDetails", {}) or {}).get("videoId")
            if vid == video_id:
                service.playlistItems().delete(id=item["id"]).execute()
                return {"removed": True, "playlist_item_id": item["id"], "video_id": video_id}

        next_page_token = result.get("nextPageToken")
        if not next_page_token:
            break

    raise RuntimeError(f"video {video_id} not found in playlist {playlist_id}")
