"""CLI entrypoint for launching the ACE Auto-DJ local server."""

from __future__ import annotations

import argparse
import json
import logging
import signal
import webbrowser
from collections.abc import Sequence
from http import HTTPStatus
from types import FrameType

from ace_auto_dj.adapters.ace_http_client import UrllibAceClient
from ace_auto_dj.adapters.ace_process import managed_ace
from ace_auto_dj.adapters.config import (
    DEFAULT_ACE_BASE_URL,
    DEFAULT_HOST,
    DEFAULT_PORT,
    load_config,
)
from ace_auto_dj.adapters.web_server import create_server


def build_parser() -> argparse.ArgumentParser:
    """Build the command-line argument parser."""
    parser = argparse.ArgumentParser(
        prog="djendlace",
        description="DJEndlACE: Endless Auto-DJ web app powered by local ACE Music V1 Flash.",
    )
    parser.add_argument(
        "--host",
        default=None,
        help=f"Bind host address (default: {DEFAULT_HOST}).",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=None,
        help=f"Bind port number (default: {DEFAULT_PORT}).",
    )
    parser.add_argument(
        "--ace-url",
        default=None,
        help=f"Local ACE Music base URL (default: {DEFAULT_ACE_BASE_URL}).",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Check ACE Music /api/info reachability and exit.",
    )
    parser.add_argument(
        "--no-ace",
        action="store_true",
        help="Skip auto-starting local ACE Music to avoid loading models into VRAM.",
    )
    parser.add_argument(
        "--no-browser",
        action="store_true",
        help="Do not automatically open the web UI in your default browser.",
    )
    return parser


def _handle_sigterm(signum: int, frame: FrameType | None) -> None:
    _ = (signum, frame)
    raise KeyboardInterrupt


def main(argv: Sequence[str] | None = None) -> int:
    """Run the ACE Auto-DJ server or healthcheck."""
    parser = build_parser()
    args = parser.parse_args(argv)
    config = load_config(host=args.host, port=args.port, ace_base_url=args.ace_url)

    if args.check:
        client = UrllibAceClient(
            base_url=config.ace_base_url,
            timeout_seconds=config.timeout_seconds,
        )
        resp = client.request("GET", "/api/info")
        print(
            json.dumps(
                {
                    "ace_url": config.ace_base_url,
                    "status": resp.status,
                    "ready": resp.status == HTTPStatus.OK,
                    "body": resp.body.decode("utf-8", errors="replace"),
                },
                ensure_ascii=False,
            )
        )
        return 0 if resp.status == HTTPStatus.OK else 1

    logging.basicConfig(level=logging.INFO, format="%(message)s")
    previous_sigterm = signal.signal(signal.SIGTERM, _handle_sigterm)
    try:
        with (
            create_server(config) as server,
            managed_ace(config.ace_base_url, enabled=not args.no_ace) as child,
        ):
            server.ace_process = child
            bound_host, bound_port = server.server_address[:2]
            browser_host = "127.0.0.1" if bound_host in ("0.0.0.0", "::") else bound_host
            ui_url = f"http://{browser_host}:{bound_port}"
            print(
                f"DJEndlACE listening on {ui_url} (proxying {config.ace_base_url})",
                flush=True,
            )
            if not args.no_browser:
                webbrowser.open(ui_url)
            server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down DJEndlACE.", flush=True)
    finally:
        signal.signal(signal.SIGTERM, previous_sigterm)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
