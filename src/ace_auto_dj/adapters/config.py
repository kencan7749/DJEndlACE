"""Configuration loader for ACE Auto-DJ local server and upstream proxy."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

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


def load_dotenv(env_path: Path | None = None) -> None:
    """Load KEY=VALUE pairs from local .env or ~/.config/djendlace/.env without overriding."""
    candidates = (
        (env_path,)
        if env_path is not None
        else (Path.cwd() / ".env", Path.home() / ".config" / "djendlace" / ".env")
    )
    for candidate in candidates:
        if not candidate.is_file():
            continue
        try:
            lines = candidate.read_text(encoding="utf-8").splitlines()
        except OSError:
            continue
        for raw_line in lines:
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, raw_val = line.partition("=")
            clean_key = key.strip()
            if not clean_key:
                continue
            clean_val = raw_val.strip()
            if clean_val.startswith(("'", '"')) and clean_val.endswith(clean_val[0]):
                clean_val = clean_val[1:-1]
            if clean_val:
                os.environ.setdefault(clean_key, clean_val)


def load_config(
    host: str | None = None,
    port: int | None = None,
    ace_base_url: str | None = None,
) -> ServerConfig:
    """Build ServerConfig from explicit arguments with environment variable fallbacks."""
    load_dotenv()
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
