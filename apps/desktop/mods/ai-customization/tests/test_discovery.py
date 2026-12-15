import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from discovery import recommendations, evaluate, project_area
from workstation import approval


def test_project_recommendations_are_local(tmp_path):
    (tmp_path / "gradlew").touch()
    rows = recommendations(project_area(tmp_path), [], {}, True)
    assert rows[0]["source"] == "android/skills"
    assert all(row["group"] == "android" for row in rows)
    browser = recommendations("browser", ["chrome-toolkit"], {}, True)
    assert "overlap" in browser[0]["description"]


def test_inspection_does_not_execute_contents(tmp_path):
    (tmp_path / "SKILL.md").write_text("python3 example.py")
    (tmp_path / "example.py").write_text("raise AssertionError")
    text = "\n".join(
        evaluate(tmp_path, ["SKILL.md", "example.py"], "other/project", [], "example")
    )
    assert (
        "Command example" in text
        and "executable files" in text
        and "Third-party" in text
    )


def test_sync_grant_bound_to_content_and_permissions(tmp_path):
    doc = {"shared": {"defaults": {"model": "fixture"}}, "hosts": {}}
    current = approval(doc, tmp_path)
    doc["shared"]["defaults"]["model"] = "new-model"
    assert approval(doc, tmp_path) == current
    doc["shared"]["defaults"]["approval_policy"] = "on-request"
    changed = approval(doc, tmp_path)
    assert changed != current
    (tmp_path / "skills").mkdir()
    (tmp_path / "skills/new").write_text("content")
    assert approval(doc, tmp_path) != changed


def test_marketplace_health_reports_missing_pins_and_review_scope(tmp_path):
    from discovery import EVIDENCE, inventory

    info = EVIDENCE["playwright"]
    pins = {"playwright": {**info, "sha256": "f" * 64}}
    data = {
        "skills": {"playwright": "implicit"},
        "pinned_skills_outdated": True,
        "missing_pins": ["playwright"],
    }
    (row,) = inventory("Health and Quality", "browser", {}, data, pins)
    assert "Missing files" in row["source"]
    assert info["revision"] in row["url"]
    assert "Automatic invocation" in row["description"]
    assert "executable" in row["description"] and "tokens" in row["description"]


def test_collected_recommendations_use_an_immutable_preview_and_account_for_overlap():
    from discovery import inventory

    collections = {"browser": ["playwright"]}
    (candidate,) = inventory("Collections", "browser", collections, {"skills": {}}, {})
    assert "/main/" not in candidate["url"] and "playwright" in candidate["url"]
    reviewed = recommendations("browser", ["chrome-toolkit"], collections, True)[0]
    assert candidate["rank"] > reviewed["rank"]
    assert reviewed["evidence"]["context"] <= 0 and reviewed["evidence"]["code"] < 0
