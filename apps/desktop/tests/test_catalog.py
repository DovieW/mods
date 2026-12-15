import sys
from pathlib import Path
from unittest.mock import patch, call

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ui"))
import catalog
from state import State


def test_registry_search_and_identity():
    assert catalog.search("resize OCR")[0]["id"] == "screenshot-tools"
    assert catalog.search("permission")
    assert len(catalog.ACTIONS) == sum(len(mod["actions"]) for mod in catalog.MODS.values())
    assert catalog.missing(catalog.MODS["battery-charging"], "windows")
    assert not catalog.missing(catalog.MODS["screenshot-tools"], "windows")


def test_read_only_and_metadata_only_recents(tmp_path):
    state = State(tmp_path / "test")
    assert state.enabled("traffic")
    assert not state.root.exists()
    state.recent("clipboard paste")
    state.recent("screenshot actions")
    state.recent("clipboard paste")
    state.recent("unrecognized content")
    assert state.get("recent") == ["clipboard paste", "screenshot actions"]


def test_disabled_service_is_stopped_once_and_restored_only_if_active(tmp_path):
    state = State(tmp_path / "data")
    with patch("state.SYSTEM", "linux"), patch("state.service", return_value=True) as service:
        assert state.toggle("remote-send", False)
        assert not state.toggle("remote-send", False)
        assert not state.enabled("remote-send")
        assert state.enabled("clipboard")
        assert state.toggle("remote-send", True)
        assert service.call_args_list == [call("is-active", "--quiet", "desktop-mods.service"),
                                          call("stop", "desktop-mods.service"), call("start", "desktop-mods.service")]
    with patch("state.SYSTEM", "linux"), patch("state.service", return_value=False) as service:
        state.toggle("ai-customization", False)
        state.toggle("ai-customization", True)
        service.assert_called_once()
