"""Local threaded HTTP server serving the Auto-DJ UI and proxying ACE Music."""

from __future__ import annotations

import json
import mimetypes
import subprocess
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import cast, override
from urllib.parse import parse_qs, urlsplit

from ace_auto_dj.adapters.ace_http_client import UrllibAceClient
from ace_auto_dj.adapters.config import ServerConfig
from ace_auto_dj.adapters.lyric_client import UrllibGeminiLyricClient, UrllibOpenAiLyricClient
from ace_auto_dj.application.service import AutoDjService

STATIC_DIR = Path(__file__).resolve().parent / "static"


class AutoDjHttpServer(ThreadingHTTPServer):
    """ThreadingHTTPServer carrying an AutoDjService and static directory."""

    allow_reuse_address = True
    daemon_threads = True

    def __init__(
        self,
        server_address: tuple[str, int],
        service: AutoDjService,
        static_dir: Path = STATIC_DIR,
    ) -> None:
        self.ace_process: subprocess.Popen[bytes] | None = None
        self.service = service
        self.static_dir = static_dir.resolve()
        super().__init__(server_address, AutoDjRequestHandler)


class AutoDjRequestHandler(BaseHTTPRequestHandler):
    """HTTP handler serving static frontend assets, DJ planning, and ACE API proxy."""

    @override
    def log_message(self, format: str, *args: object) -> None:
        """Silence default per-request stderr noise during normal operation."""
        _ = (format, args)

    def _dj_server(self) -> AutoDjHttpServer:
        return cast(AutoDjHttpServer, self.server)

    def _send_bytes(
        self,
        status: int,
        content_type: str,
        body: bytes,
        no_cache: bool = False,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        if no_cache:
            self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, status: int, data: object) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self._send_bytes(
            status=status,
            content_type="application/json; charset=utf-8",
            body=body,
            no_cache=True,
        )

    def _read_body(self) -> bytes:
        length_header = self.headers.get("Content-Length", "0")
        length = int(length_header) if length_header.isdigit() else 0
        if length <= 0:
            return b""
        return self.rfile.read(length)

    def _serve_static(self, rel_path: str) -> None:
        static_root = self._dj_server().static_dir
        candidate = (static_root / rel_path.lstrip("/")).resolve()
        if static_root not in candidate.parents and candidate != static_root:
            self._send_json(403, {"error": "Forbidden path"})
            return
        if not candidate.is_file():
            self._send_json(404, {"error": "Static asset not found"})
            return

        content_type, _ = mimetypes.guess_type(str(candidate))
        mime = content_type or "application/octet-stream"
        if mime.startswith("text/") or mime in ("application/javascript", "application/json"):
            mime = f"{mime}; charset=utf-8"
        self._send_bytes(status=200, content_type=mime, body=candidate.read_bytes(), no_cache=True)

    def do_OPTIONS(self) -> None:
        """Handle CORS preflight requests."""
        self._send_bytes(status=204, content_type="text/plain", body=b"")

    def do_GET(self) -> None:
        """Route GET requests across frontend assets, DJ helpers, and ACE API proxy."""
        parsed = urlsplit(self.path)
        path = parsed.path
        service = self._dj_server().service

        if path in ("/", "/index.html"):
            self._serve_static("index.html")
        elif path.startswith("/static/"):
            self._serve_static(path.removeprefix("/static/"))
        elif path == "/dj/presets":
            self._send_json(200, {"presets": service.list_presets()})
        elif path == "/dj/lyric-providers":
            self._send_json(200, service.list_lyric_providers())
        elif path == "/dj/camelot":
            params = parse_qs(parsed.query)
            raw_key = params.get("key", [""])[0]
            try:
                self._send_json(200, service.resolve_camelot(raw_key))
            except ValueError as err:
                self._send_json(400, {"error": str(err)})
        elif path.startswith("/api/"):
            proxied = service.proxy_ace(method="GET", api_path=path, query=parsed.query)
            child = self._dj_server().ace_process
            if path == "/api/info" and proxied.status == HTTPStatus.BAD_GATEWAY and child:
                phase = "loading" if child.poll() is None else "failed"
                self._send_json(proxied.status, {"local_launch": phase})
                return
            self._send_bytes(
                status=proxied.status,
                content_type=proxied.content_type,
                body=proxied.body,
                no_cache=True,
            )
        else:
            self._send_json(404, {"error": f"Not found: {path}"})

    def _handle_cleanup_session(self, service: AutoDjService, raw_body: bytes) -> None:
        try:
            payload = _parse_json_object(raw_body)
            raw_id = payload.get("session_id")
            if not isinstance(raw_id, str):
                self._send_json(400, {"error": "session_id must be a string"})
                return
            proxied = service.delete_ace_session(raw_id)
            status = 200 if proxied.status < HTTPStatus.BAD_REQUEST else proxied.status
            self._send_json(status, {"deleted": raw_id.strip(), "upstream_status": proxied.status})
        except (UnicodeDecodeError, json.JSONDecodeError, TypeError, ValueError) as err:
            self._send_json(400, {"error": str(err)})

    def do_POST(self) -> None:
        """Route POST requests to the DJ track planner or ACE Music session creation."""
        parsed = urlsplit(self.path)
        path = parsed.path
        service = self._dj_server().service
        raw_body = self._read_body()
        content_type = self.headers.get("Content-Type")

        if path == "/dj/plan-next":
            try:
                payload = _parse_json_object(raw_body)
                plan = service.plan_next(payload)
                self._send_json(200, plan)
            except (UnicodeDecodeError, json.JSONDecodeError, TypeError, ValueError) as err:
                self._send_json(400, {"error": str(err)})
        elif path == "/dj/lyrics":
            try:
                payload = _parse_json_object(raw_body)
                generated = service.generate_lyrics(payload)
                self._send_json(200, generated)
            except (UnicodeDecodeError, json.JSONDecodeError, TypeError, ValueError) as err:
                self._send_json(400, {"error": str(err)})
            except RuntimeError as err:
                self._send_json(502, {"error": str(err)})
        elif path == "/dj/vibe":
            try:
                payload = _parse_json_object(raw_body)
                generated = service.generate_vibe(payload)
                self._send_json(200, generated)
            except (UnicodeDecodeError, json.JSONDecodeError, TypeError, ValueError) as err:
                self._send_json(400, {"error": str(err)})
            except RuntimeError as err:
                self._send_json(502, {"error": str(err)})
        elif path == "/dj/cleanup-session":
            self._handle_cleanup_session(service, raw_body)
        elif path.startswith("/api/"):
            proxied = service.proxy_ace(
                method="POST",
                api_path=path,
                query=parsed.query,
                body=raw_body,
                content_type=content_type or "application/json",
            )
            self._send_bytes(
                status=proxied.status,
                content_type=proxied.content_type,
                body=proxied.body,
                no_cache=True,
            )
        else:
            self._send_json(404, {"error": f"Not found: {path}"})


def _parse_json_object(raw_body: bytes) -> dict[str, object]:
    decoded: object = json.loads(raw_body.decode("utf-8") or "{}")
    if not isinstance(decoded, dict):
        raise TypeError("JSON body must be an object")
    return cast(dict[str, object], decoded)


def create_server(
    config: ServerConfig,
    service: AutoDjService | None = None,
) -> AutoDjHttpServer:
    """Create a configured AutoDjHttpServer instance ready to serve."""
    resolved_service = service or AutoDjService(
        UrllibAceClient(
            base_url=config.ace_base_url,
            timeout_seconds=config.timeout_seconds,
        ),
        lyric_generators=(
            UrllibGeminiLyricClient(),
            UrllibOpenAiLyricClient(),
        ),
    )
    return AutoDjHttpServer((config.host, config.port), service=resolved_service)
