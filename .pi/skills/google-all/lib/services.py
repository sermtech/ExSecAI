"""
Google API service builder.

Thin wrapper that loads credentials and returns an authenticated service client.
"""

from googleapiclient.discovery import build

from .auth import load_credentials


def get_service(service_name, version, email):
    """Build and return a Google API service client.

    Args:
        service_name: Google API service name (e.g. "gmail", "calendar", "drive").
        version: API version string (e.g. "v1", "v3").
        email: Google account email whose stored credentials to use.

    Returns:
        googleapiclient.discovery.Resource -- authenticated service client.
    """
    creds = load_credentials(email)
    return build(service_name, version, credentials=creds)
