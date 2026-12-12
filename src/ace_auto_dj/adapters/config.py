"""Configuration loader for ACE Auto-DJ local server and upstream proxy."""

from __future__ import annotations

import os
from dataclasses import dataclass

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765
DEFAULT_ACE_BASE_URL = "http://127.0.0.1:23765"
DEFAULT_TIMEOUT_SECONDS = 30.0


@dataclass(frozen=True)
class ServerConfig:
    """Runtime network configuration for the local Auto-DJ server."""

    host: str = DEFAULT_HOST
    port: int = DEFAULT_PORT
    ace_base_url: str = DEFAULT_ACE_BASE_URL
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS


def load_config(
    host: str | None = None,
    port: int | None = None,
    ace_base_url: str | None = None,
) -> ServerConfig:
    """Build ServerConfig from explicit arguments with environment variable fallbacks."""
    resolved_host = host or os.environ.get("ACE_AUTO_DJ_HOST", DEFAULT_HOST)
    env_port = os.environ.get("ACE_AUTO_DJ_PORT")
    resolved_port = port if port is not None else (int(env_port) if env_port else DEFAULT_PORT)
    resolved_ace = (ace_base_url or os.environ.get("ACE_MUSIC_URL", DEFAULT_ACE_BASE_URL)).rstrip(
        "/"
    )
    return ServerConfig(
        host=resolved_host,
        port=resolved_port,
        ace_base_url=resolved_ace,
        timeout_seconds=DEFAULT_TIMEOUT_SECONDS,
    )
