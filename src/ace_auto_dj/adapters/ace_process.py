"""Own only the local ACE Music process started for this DJ session."""

import logging
import os
import shutil
import signal
import socket
import subprocess
from collections.abc import Generator
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit

from ace_auto_dj.adapters.config import DEFAULT_ACE_BASE_URL


def _start(url: str) -> subprocess.Popen[bytes] | None:
    if url != DEFAULT_ACE_BASE_URL:
        return None

    port = urlsplit(url).port
    assert port is not None
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=1):
            logging.info("Using existing ACE Music listener at %s", url)
            return None
    except ConnectionRefusedError:
        pass

    executable = shutil.which("acemusic") or str(Path.home() / ".local/bin/acemusic")
    logging.info("Starting ACE Music at %s (UI is available while models warm up)", url)
    return subprocess.Popen([executable, "serve", "--port", str(port)], start_new_session=True)


def _force_kill(child: subprocess.Popen[bytes]) -> None:
    try:
        os.killpg(child.pid, signal.SIGKILL)
    except (OSError, TypeError):
        child.kill()
    child.wait()


@contextmanager
def managed_ace(url: str, *, enabled: bool = True) -> Generator[subprocess.Popen[bytes] | None]:
    """Reuse existing listeners and stop only a foreground service we launched."""
    if not enabled:
        yield None
        return

    try:
        child = _start(url)
    except OSError as exc:
        logging.warning("Unable to auto-start ACE Music: %s", exc)
        child = None
    try:
        yield child
    finally:
        if child is not None and child.poll() is None:
            child.send_signal(signal.SIGINT)
            try:
                child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                _force_kill(child)
