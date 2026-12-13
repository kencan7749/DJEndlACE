"""Lifecycle checks without loading models or opening a real socket."""

import os
import signal
from pathlib import Path
from unittest.mock import patch

from ace_auto_dj.adapters.ace_process import managed_ace
from ace_auto_dj.adapters.config import DEFAULT_ACE_BASE_URL, load_dotenv

MODULE = "ace_auto_dj.adapters.ace_process"


def test_owned_service_starts_and_stops() -> None:
    """Pin the proxy port and shut down the foreground child."""
    with (
        patch(f"{MODULE}.socket.create_connection", side_effect=ConnectionRefusedError),
        patch(f"{MODULE}.shutil.which", return_value="/bin/acemusic"),
        patch(f"{MODULE}.subprocess.Popen") as spawn,
    ):
        spawn.return_value.poll.return_value = None
        with managed_ace(DEFAULT_ACE_BASE_URL) as child:
            assert child is spawn.return_value
            spawn.assert_called_once_with(
                ["/bin/acemusic", "serve", "--port", "23765"], start_new_session=True
            )
        spawn.return_value.send_signal.assert_called_once_with(signal.SIGINT)
        spawn.return_value.wait.assert_called_once()


def test_existing_or_external_service_is_not_managed() -> None:
    """Never duplicate models or touch a user-managed service."""
    with (
        patch(f"{MODULE}.socket.create_connection") as connect,
        patch(f"{MODULE}.subprocess.Popen") as spawn,
    ):
        with managed_ace("https://example.com") as external:
            assert external is None
        connect.assert_not_called()
        with managed_ace(DEFAULT_ACE_BASE_URL) as existing:
            assert existing is None
        connect.assert_called_once()
        spawn.assert_not_called()


def test_disabled_managed_ace_skips_startup() -> None:
    """Opting out via enabled=False never probes or launches ACE Music."""
    with (
        patch(f"{MODULE}.socket.create_connection") as connect,
        patch(f"{MODULE}.subprocess.Popen") as spawn,
    ):
        with managed_ace(DEFAULT_ACE_BASE_URL, enabled=False) as child:
            assert child is None
        connect.assert_not_called()
        spawn.assert_not_called()


def test_load_dotenv_sets_missing_keys_without_overwriting_existing(tmp_path: Path) -> None:
    """Local .env file populates unset keys while preserving explicit shell env vars."""
    env_file = tmp_path / ".env"
    env_file.write_text(
        '# comment\nDJENDLACE_TEST_KEY="from-file"\nDJENDLACE_EXISTING_KEY=ignored\n',
        encoding="utf-8",
    )
    with patch.dict(os.environ, {"DJENDLACE_EXISTING_KEY": "from-shell"}, clear=False):
        os.environ.pop("DJENDLACE_TEST_KEY", None)
        load_dotenv(env_file)
        assert os.environ.get("DJENDLACE_TEST_KEY") == "from-file"
        assert os.environ.get("DJENDLACE_EXISTING_KEY") == "from-shell"
