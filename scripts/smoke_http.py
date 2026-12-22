"""Shared HTTP request defaults for deployment smoke checks."""

SMOKE_USER_AGENT = "ApuVideo-DeployGuard/1.0"


def request_with_user_agent(client, method, url, **kwargs):
    """Send a smoke request with the required fixed User-Agent on every call."""
    headers = dict(kwargs.pop("headers", {}) or {})
    headers["User-Agent"] = SMOKE_USER_AGENT
    return client.request(method, url, headers=headers, **kwargs)
