"""HTTP client adapter for communicating with local ACE Music V1 Flash."""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import cast

from ace_auto_dj.application.service import ProxyResponse


class UrllibAceClient:
    """Zero-dependency HTTP client forwarding requests to ACE Music."""

    def __init__(self, base_url: str, timeout_seconds: float = 30.0) -> None:
        self._base_url = base_url.rstrip("/")
        self._timeout_seconds = timeout_seconds

    def request(
        self,
        method: str,
        path_and_query: str,
        body: bytes | None = None,
        content_type: str | None = None,
    ) -> ProxyResponse:
        """Send an HTTP request to ACE Music and return a normalized ProxyResponse."""
        url = f"{self._base_url}{path_and_query}"
        headers: dict[str, str] = {}
        if content_type:
            headers["Content-Type"] = content_type

        req = urllib.request.Request(
            url=url,
            data=body if method in ("POST", "PUT", "PATCH") else None,
            headers=headers,
            method=method,
        )

        try:
            with urllib.request.urlopen(req, timeout=self._timeout_seconds) as resp:
                status = int(resp.status)
                resp_type = str(resp.headers.get("Content-Type", "application/octet-stream"))
                payload = cast(bytes, resp.read())
                return ProxyResponse(status=status, content_type=resp_type, body=payload)
        except urllib.error.HTTPError as err:
            err_type = str(err.headers.get("Content-Type", "application/json; charset=utf-8"))
            err_body = err.read()
            return ProxyResponse(status=int(err.code), content_type=err_type, body=err_body)
        except urllib.error.URLError as err:
            payload = json.dumps(
                {
                    "error": "ACE Music server is unreachable",
                    "upstream": self._base_url,
                    "detail": str(err.reason),
                }
            ).encode("utf-8")
            return ProxyResponse(
                status=502,
                content_type="application/json; charset=utf-8",
                body=payload,
            )
        except TimeoutError:
            payload = json.dumps(
                {
                    "error": "ACE Music request timed out",
                    "upstream": self._base_url,
                }
            ).encode("utf-8")
            return ProxyResponse(
                status=504,
                content_type="application/json; charset=utf-8",
                body=payload,
            )
