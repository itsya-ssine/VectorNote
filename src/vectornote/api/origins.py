"""Protection against other websites using the API through the person's browser.

The API has no login, and CORS only stops a foreign page from *reading* a response: a plain
form upload would still be carried out. So requests are refused when they

* name an unknown `Host` (DNS rebinding: a foreign domain that points at this machine), or
* carry an `Origin` that is neither an allowed host nor listed in the CORS origins.

Programs such as curl send no `Origin` and are not affected.
"""

from __future__ import annotations

from collections.abc import Sequence
from urllib.parse import urlsplit

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send


def _hostname(url: str) -> str | None:
    try:
        return urlsplit(url).hostname
    except ValueError:
        return None


class LocalRequestsOnly:
    """`hosts` are host names without a port; `*` in either list switches that check off."""

    def __init__(self, app: ASGIApp, hosts: Sequence[str], origins: Sequence[str]) -> None:
        self.app = app
        self.hosts = {host.lower().strip("[]") for host in hosts}
        self.origins = {origin.lower().rstrip("/") for origin in origins}

    def _refusal(self, host: str, origin: str | None) -> str | None:
        if "*" not in self.hosts and _hostname(f"//{host}") not in self.hosts:
            return "Unknown host. Add it to VECTORNOTE_ALLOWED_HOSTS to allow it."
        if origin is None or "*" in self.origins or origin.lower() in self.origins:
            return None
        if _hostname(origin) in self.hosts:
            return None
        return "Requests from this website are not allowed (see VECTORNOTE_CORS_ORIGINS)."

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            headers = dict(scope["headers"])
            origin = headers.get(b"origin")
            refusal = self._refusal(
                headers.get(b"host", b"").decode("latin-1"),
                origin.decode("latin-1") if origin is not None else None,
            )
            if refusal is not None:
                await JSONResponse({"detail": refusal}, status_code=403)(scope, receive, send)
                return
        await self.app(scope, receive, send)
