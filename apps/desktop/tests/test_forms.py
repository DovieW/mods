from unittest.mock import patch

import pytest
import providers
from state import State


def test_form_grant_and_choices(tmp_path):
    state = State(tmp_path / "state")
    request = dict(
        protocol=1, action="mods-form-decisions", fields=["Who", "Where"], keys=["name"]
    )
    state.set("grant.browser-text.openai", True)
    with patch.object(providers, "fetch") as fetch:
        with pytest.raises(ValueError):
            providers.browser(request, state)
        state.set("grant.browser-forms.openai", True)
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
