"""Auth failures carry a pointer to the browser read path; other errors do not."""
import json
import os
import subprocess
import sys

import google_cli

SKILL_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def test_revoked_refresh_token_gets_browser_fallback():
    exc = Exception("('invalid_grant: Token has been expired or revoked.', "
                    "{'error': 'invalid_grant'})")
    payload = google_cli._error_payload(exc, "me@example.com")
    assert payload["status"] == "error"
    assert "invalid_grant" in payload["error"]
    assert "authorize --email me@example.com" in payload["browser_fallback"]
    assert "mailbox.py" in payload["browser_fallback"]


def test_missing_credentials_gets_browser_fallback():
    exc = FileNotFoundError("No credentials found for x@example.com at C:/c/x.json. "
                            "Run 'authorize' first.")
    assert "browser_fallback" in google_cli._error_payload(exc, "x@example.com")


def test_ordinary_error_has_no_fallback():
    payload = google_cli._error_payload(ValueError("Draft not found: abc"), "me@example.com")
    assert payload == {"status": "error", "error": "Draft not found: abc"}


def test_cli_without_credentials_prints_fallback(tmp_path):
    env = dict(os.environ, WORKSPACE_MCP_CREDENTIALS_DIR=str(tmp_path))
    proc = subprocess.run(
        [sys.executable, "-X", "utf8", os.path.join(SKILL_DIR, "google_cli.py"),
         "gmail-labels", "--account", "nobody@example.com"],
        capture_output=True, text=True, encoding="utf-8", env=env, timeout=60)
    assert proc.returncode == 1
    out = json.loads(proc.stdout)
    assert out["status"] == "error"
    assert "authorize --email nobody@example.com" in out["browser_fallback"]


def test_batch_without_credentials_prints_fallback(tmp_path):
    env = dict(os.environ, WORKSPACE_MCP_CREDENTIALS_DIR=str(tmp_path))
    line = json.dumps({"command": "gmail-labels", "args": {"account": "nobody@example.com"}})
    proc = subprocess.run(
        [sys.executable, "-X", "utf8", os.path.join(SKILL_DIR, "google_cli.py"), "batch"],
        input=line + "\n", capture_output=True, text=True, encoding="utf-8", env=env,
        timeout=60)
    out = json.loads(proc.stdout.strip().splitlines()[-1])
    assert "browser_fallback" in out
