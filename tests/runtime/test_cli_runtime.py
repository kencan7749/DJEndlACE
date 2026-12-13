"""Runtime tests exercising the real threaded HTTP server and ACE Music proxy."""

from __future__ import annotations

import json
import threading
import urllib.request
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import cast, override

from ace_auto_dj.adapters.config import ServerConfig
from ace_auto_dj.adapters.web_server import create_server

MIN_PRESET_COUNT = 6
EXPECTED_STEPPED_BPM_MIN = 124
EXPECTED_STEPPED_BPM_MAX = 126


class _FakeAceHandler(BaseHTTPRequestHandler):
    """Minimal local HTTP server emulating ACE Music V1 Flash endpoints."""

    @override
    def log_message(self, format: str, *args: object) -> None:
        _ = (format, args)

    def _reply(self, status: int, content_type: str, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        if self.path == "/api/info":
            self._reply(200, "application/json", b'{"readiness":"ready","audio_backend":"mlx"}')
            return
        if self.path.startswith("/api/sessions/test123/events"):
            payload = json.dumps(
                {
                    "status": "complete",
                    "events": [
                        {
                            "event": "metadata",
                            "seq": 1,
                            "metadata": {"bpm": 124, "keyscale": "E minor"},
                        },
                        {"event": "status", "seq": 2, "status": "complete"},
                    ],
                }
            ).encode("utf-8")
            self._reply(200, "application/json", payload)
            return
        if self.path == "/api/sessions/test123/mp3":
            self._reply(200, "audio/mpeg", b"ID3FAKEAUDIO")
            return
        self._reply(404, "application/json", b'{"error":"not found"}')

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        _ = self.rfile.read(length)
        if self.path == "/api/sessions":
            self._reply(200, "application/json", b'{"id":"test123","status":"running"}')
            return
        if self.path == "/api/sessions/test123/stop":
            self._reply(200, "application/json", b'{"id":"test123","status":"stopped"}')
            return
        self._reply(404, "application/json", b'{"error":"not found"}')


def _get_json(url: str) -> dict[str, object]:
    with urllib.request.urlopen(url) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _post_json(url: str, payload: dict[str, object]) -> dict[str, object]:
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _assert_lyric_routes(base: str) -> None:
    providers = _get_json(f"{base}/dj/lyric-providers")["providers"]
    assert isinstance(providers, dict)
    assert providers["offline"] is True
    lyric_resp = _post_json(
        f"{base}/dj/lyrics",
        {"caption": "Nineties boom bap hip hop", "target_bpm": 92, "duration": 90},
    )
    assert lyric_resp["style"] == "hiphop"
    assert "[Verse 1]" in str(lyric_resp["lyrics"])

    vibe_resp = _post_json(
        f"{base}/dj/vibe",
        {"caption": "Warm deep house", "target_bpm": 122, "seed_note": "rooftop"},
    )
    assert vibe_resp["source"] == "offline"
    assert str(vibe_resp["vibe"]).strip()


def test_web_server_serves_ui_planner_and_ace_proxy() -> None:
    """Start both a mock ACE server and AutoDjHttpServer and verify end-to-end HTTP flows."""
    ace_server = HTTPServer(("127.0.0.1", 0), _FakeAceHandler)
    ace_port = ace_server.server_address[1]
    ace_thread = threading.Thread(target=ace_server.serve_forever, daemon=True)
    ace_thread.start()

    config = ServerConfig(
        host="127.0.0.1",
        port=0,
        ace_base_url=f"http://127.0.0.1:{ace_port}",
    )
    dj_server = create_server(config)
    dj_port = dj_server.server_address[1]
    dj_thread = threading.Thread(target=dj_server.serve_forever, daemon=True)
    dj_thread.start()

    base = f"http://127.0.0.1:{dj_port}"
    try:
        with urllib.request.urlopen(f"{base}/") as resp:
            html = resp.read().decode("utf-8")
            assert resp.status == HTTPStatus.OK
            assert "DJEndlACE" in html
            assert resp.headers.get("Access-Control-Allow-Origin") == "*"

        with urllib.request.urlopen(f"{base}/static/app.js") as resp:
            js = resp.read().decode("utf-8")
            assert resp.status == HTTPStatus.OK
            assert "startCrossfade" in js

        presets_payload = _get_json(f"{base}/dj/presets")
        presets = presets_payload["presets"]
        assert isinstance(presets, list)
        assert len(cast(list[object], presets)) >= MIN_PRESET_COUNT

        plan = _post_json(
            f"{base}/dj/plan-next",
            {
                "current_bpm": 122,
                "current_keyscale": "A minor",
                "target_bpm": 128,
                "duration": 90,
                "track_index": 0,
            },
        )
        assert plan["camelot"] == "9A"
        assert plan["keyscale"] == "E minor"
        bpm_val = plan["bpm"]
        assert isinstance(bpm_val, int)
        assert EXPECTED_STEPPED_BPM_MIN <= bpm_val <= EXPECTED_STEPPED_BPM_MAX

        assert _get_json(f"{base}/api/info")["readiness"] == "ready"

        created = _post_json(
            f"{base}/api/sessions",
            {"caption": "deep house", "bpm": 124, "duration": 60},
        )
        assert created["id"] == "test123"
        assert _get_json(f"{base}/api/sessions/test123/events?since=0")["status"] == "complete"

        with urllib.request.urlopen(f"{base}/api/sessions/test123/mp3") as resp:
            audio = resp.read()
            assert audio == b"ID3FAKEAUDIO"

        stopped = _post_json(f"{base}/api/sessions/test123/stop", {})
        assert stopped["status"] == "stopped"
        _assert_lyric_routes(base)
    finally:
        dj_server.shutdown()
        dj_server.server_close()
        ace_server.shutdown()
        ace_server.server_close()
