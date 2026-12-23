from unittest.mock import patch

import pytest
import providers
from state import State


def test_legacy_form_choices_without_grants(tmp_path):
    state = State(tmp_path / "state")
    request = dict(
        protocol=1, action="mods-form-decisions", fields=["Who", "Where"], keys=["name"]
    )
    with patch.object(providers, "fetch") as fetch:
        for bad in (dict(value="private"), dict(keys=[]), dict(fields=["x"] * 33)):
            with pytest.raises(ValueError):
                providers.browser({**request, **bad}, state)
        fetch.assert_not_called()
        fetch.return_value = {
            "answers": [
                dict(type="choice", choice="name", confidence=0.98),
                dict(type="refusal"),
            ]
        }
        assert providers.browser(request, state)["answers"] == ["name", "skip"]
        assert fetch.call_args.args[:2] == (
            "https://api.openai.com/v1/decisions",
            "openai",
        )
