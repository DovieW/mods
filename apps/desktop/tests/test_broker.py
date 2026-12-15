from pathlib import Path
import sys
from unittest.mock import patch
import pytest
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ui"))
import broker
from state import State


def test_native_messages_cannot_request_companion_credentials(tmp_path):
    state = State(tmp_path / "data")
    state.set("grant.browser-audio.openai", True)
    with patch("vault.read", return_value="fixture") as read:
        for attempt in [None, {"action": "companion", "protocol": 1},
                        {"action": "mods-provider-text", "protocol": 1, "feature": "browser-audio", "text": "x"}]:
            with pytest.raises(ValueError):
                broker.run("browser", attempt, state)
        read.assert_not_called()
        assert set(broker.run("companion", None, state)) == {"available"}
        read.assert_not_called()
        state.set("grant.browser-audio.openai", False)
        with pytest.raises(ValueError):
            broker.run("companion", None, state)
