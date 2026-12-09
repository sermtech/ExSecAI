"""
Google Workspace credential management for CLI use.

Stores credentials at ~/.google_workspace_mcp/credentials/. This path is
intentionally preserved for compatibility with pre-existing credential files.

No async. No MCP/FastMCP. No server. Plain synchronous Python.
"""

import json
import logging
import os
from datetime import datetime
from typing import List, Optional

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow

from .scopes import get_scopes_for_services

# Services the CLI implements; authorize() defaults to these so we never
# request scopes for APIs not enabled in the user's Cloud project (Google
# rejects those consent requests with Error 400 invalid_request).
DEFAULT_SERVICE_SCOPES = ["gmail", "calendar", "drive", "docs", "sheets", "tasks"]

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Credential directory resolution
# ---------------------------------------------------------------------------

def _get_credentials_dir():
    """Resolve the credentials directory.

    Priority:
      1. WORKSPACE_MCP_CREDENTIALS_DIR env var
      2. GOOGLE_MCP_CREDENTIALS_DIR env var (backward compat)
      3. ~/.google_workspace_mcp/credentials/
    """
    workspace_dir = os.getenv("WORKSPACE_MCP_CREDENTIALS_DIR")
    if workspace_dir:
        return os.path.expanduser(workspace_dir)

    google_dir = os.getenv("GOOGLE_MCP_CREDENTIALS_DIR")
    if google_dir:
        return os.path.expanduser(google_dir)

    home = os.path.expanduser("~")
    if home and home != "~":
        return os.path.join(home, ".google_workspace_mcp", "credentials")

    return os.path.join(os.getcwd(), ".credentials")


CREDENTIALS_DIR = _get_credentials_dir()


def _get_client_secrets_path():
    """Resolve the OAuth client secrets file path.

    Priority:
      1. GOOGLE_CLIENT_SECRET_PATH env var
      2. GOOGLE_CLIENT_SECRETS env var
      3. ~/.google_workspace_mcp/client_secret.json
    """
    env_path = os.getenv("GOOGLE_CLIENT_SECRET_PATH") or os.getenv("GOOGLE_CLIENT_SECRETS")
    if env_path:
        return env_path
    home = os.path.expanduser("~")
    return os.path.join(home, ".google_workspace_mcp", "client_secret.json")


CLIENT_SECRETS_PATH = _get_client_secrets_path()


# ---------------------------------------------------------------------------
# Credential I/O
# ---------------------------------------------------------------------------

def _cred_path(email):
    """Return the file path for a user's credential JSON."""
    os.makedirs(CREDENTIALS_DIR, exist_ok=True)
    return os.path.join(CREDENTIALS_DIR, "%s.json" % email)


def load_credentials(email):
    """Load credentials for *email*, auto-refreshing if expired.

    Args:
        email: Google account email address.

    Returns:
        google.oauth2.credentials.Credentials -- ready to use.

    Raises:
        FileNotFoundError: no credential file for this email.
        RuntimeError: credentials are invalid and cannot be refreshed.
    """
    path = _cred_path(email)
    if not os.path.exists(path):
        raise FileNotFoundError(
            "No credentials found for %s at %s. Run 'authorize' first." % (email, path)
        )

    with open(path, "r", encoding="utf-8") as fh:
        data = json.load(fh)

    expiry = None
    if data.get("expiry"):
        try:
            expiry = datetime.fromisoformat(data["expiry"])
            if expiry.tzinfo is not None:
                expiry = expiry.replace(tzinfo=None)
        except (ValueError, TypeError):
            pass

    creds = Credentials(
        token=data.get("token"),
        refresh_token=data.get("refresh_token"),
        token_uri=data.get("token_uri"),
        client_id=data.get("client_id"),
        client_secret=data.get("client_secret"),
        scopes=data.get("scopes"),
        expiry=expiry,
    )

    # Auto-refresh if expired
    if creds.expired and creds.refresh_token:
        logger.info("Credentials for %s expired -- refreshing.", email)
        creds.refresh(Request())
        save_credentials(email, creds)
        logger.info("Credentials for %s refreshed and saved.", email)
    elif not creds.valid and not creds.refresh_token:
        raise RuntimeError(
            "Credentials for %s are invalid and have no refresh token. "
            "Run 'authorize' again." % email
        )

    return creds


def save_credentials(email, credentials):
    """Persist *credentials* to disk for *email*.

    The JSON format matches the MCP project so files are interchangeable.
    """
    path = _cred_path(email)
    data = {
        "token": credentials.token,
        "refresh_token": credentials.refresh_token,
        "token_uri": credentials.token_uri,
        "client_id": credentials.client_id,
        "client_secret": credentials.client_secret,
        "scopes": credentials.scopes,
        "expiry": credentials.expiry.isoformat() if credentials.expiry else None,
    }
    os.makedirs(CREDENTIALS_DIR, exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2)
    logger.info("Saved credentials for %s to %s", email, path)


def list_accounts():
    """Return a sorted list of email addresses that have stored credentials."""
    if not os.path.isdir(CREDENTIALS_DIR):
        return []
    return sorted(
        fn[:-5]
        for fn in os.listdir(CREDENTIALS_DIR)
        if fn.endswith(".json")
    )


# ---------------------------------------------------------------------------
# OAuth authorization flow (local browser, InstalledAppFlow)
# ---------------------------------------------------------------------------

def _load_client_config():
    """Load OAuth client config from env vars or client_secret.json file.

    Returns:
        dict -- client config in the format expected by InstalledAppFlow.

    Raises:
        FileNotFoundError: when no config source is available.
    """
    # 1) Try environment variables
    client_id = os.getenv("GOOGLE_OAUTH_CLIENT_ID")
    client_secret = os.getenv("GOOGLE_OAUTH_CLIENT_SECRET")
    if client_id and client_secret:
        return {
            "installed": {
                "client_id": client_id,
                "client_secret": client_secret,
                "auth_uri": "https://accounts.google.com/o/oauth2/auth",
                "token_uri": "https://oauth2.googleapis.com/token",
                "auth_provider_x509_cert_url": "https://www.googleapis.com/oauth2/v1/certs",
                "redirect_uris": ["http://localhost"],
            }
        }

    # 2) Try client_secret.json file
    if not os.path.exists(CLIENT_SECRETS_PATH):
        raise FileNotFoundError(
            "No OAuth client config found. Either set GOOGLE_OAUTH_CLIENT_ID and "
            "GOOGLE_OAUTH_CLIENT_SECRET env vars, or place a client_secret.json at %s"
            % CLIENT_SECRETS_PATH
        )

    with open(CLIENT_SECRETS_PATH, "r", encoding="utf-8") as fh:
        config = json.load(fh)

    # Validate structure
    if "installed" in config or "web" in config:
        return config

    raise ValueError(
        "client_secret.json at %s has unexpected format (expected 'installed' or 'web' key)."
        % CLIENT_SECRETS_PATH
    )


def authorize(email, scopes=None):
    """Run a local OAuth flow in the browser and save the resulting credentials.

    Args:
        email: Google account email to authorize (used as the storage key).
        scopes: list of scope URLs. Defaults to all scopes.

    Returns:
        google.oauth2.credentials.Credentials
    """
    if scopes is None:
        scopes = get_scopes_for_services(DEFAULT_SERVICE_SCOPES)

    client_config = _load_client_config()

    # Use InstalledAppFlow for local browser-based auth
    flow = InstalledAppFlow.from_client_config(client_config, scopes=scopes)

    # Allow HTTP for localhost
    os.environ["OAUTHLIB_INSECURE_TRANSPORT"] = "1"

    credentials = flow.run_local_server(
        port=0,  # auto-pick a free port
        access_type="offline",
        prompt="consent",
    )

    save_credentials(email, credentials)
    logger.info("Authorization complete for %s", email)
    return credentials


# Substrings of a refresh failure that mean the stored token is dead for good.
REVOKED_MARKERS = ("invalid_grant", "revoked", "Token has been expired")


def needs_reauth(exc):
    """True when *exc* can only be cured by running 'authorize' again:
    a revoked/expired refresh token, or no usable credentials at all."""
    msg = str(exc)
    return any(marker in msg for marker in REVOKED_MARKERS) or "Run 'authorize'" in msg


def check_auth(email):
    """Validate stored credentials for *email* against Google.

    Returns a dict with a status of "valid", "revoked", "invalid", or
    "no_credentials", plus (when valid) the granted scopes. Catches the
    silent refresh-token revocation that otherwise only surfaces as a
    runtime invalid_grant error.
    """
    path = _cred_path(email)
    if not os.path.exists(path):
        return {
            "email": email,
            "status": "no_credentials",
            "detail": "No credentials found at %s. Run 'authorize' first." % path,
        }

    try:
        # load_credentials auto-refreshes an expired token; a revoked
        # refresh token raises invalid_grant here.
        creds = load_credentials(email)
    except Exception as exc:  # noqa: BLE001 - report any auth failure to the user
        msg = str(exc)
        if any(marker in msg for marker in REVOKED_MARKERS):
            return {"email": email, "status": "revoked", "detail": msg}
        return {"email": email, "status": "invalid", "detail": msg}

    # Confirm the (fresh) access token with Google and list granted scopes.
    try:
        import urllib.request
        from urllib.parse import urlencode

        url = "https://oauth2.googleapis.com/tokeninfo?" + urlencode(
            {"access_token": creds.token}
        )
        with urllib.request.urlopen(url, timeout=15) as resp:  # noqa: S310 - tokeninfo over https
            info = json.loads(resp.read().decode("utf-8"))
        granted = info.get("scope", "").split()
        return {
            "email": email,
            "status": "valid",
            "scope_count": len(granted),
            "scopes": granted,
            "expires_in_seconds": info.get("expires_in"),
        }
    except Exception as exc:  # noqa: BLE001 - network hiccup is not a revoked token
        return {
            "email": email,
            "status": "valid",
            "detail": "Token refreshed OK but verification call failed: %s" % exc,
        }
