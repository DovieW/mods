"""Offline recommendations. Only explicit searches and previews contact a catalog."""

from datetime import date
import json
import shutil
from pathlib import Path
import re

# Human-reviewed public catalog paths. Resolve immutable pins on preview.
SOURCES = {
    "desktop": [
        ("cli-creator", "Design help, errors and automation for user-facing commands."),
        ("screenshot", "Inspect window geometry during interactive desktop testing."),
    ],
    "browser": [
        ("playwright", "Exercise an extension in an isolated Chromium session.")
    ],
    "android": [
        ("jetpack-compose-performance", "Profile Compose recomposition and layout.")
    ],
    "ui": [("playwright-interactive", "Compare keyboard flow and responsive states.")],
    "infrastructure": [
        ("security-threat-model", "Review trust boundaries and data flow."),
        ("cloudflare-deploy", "Check service configuration against platform tooling."),
    ],
    "performance": [
        ("gh-fix-ci", "Inspect failing checks and isolate costly regressions.")
    ],
    "research": [
        ("openai-docs", "Consult upstream API guidance before changing an adapter.")
    ],
}
COMMAND = re.compile(
    r"(?m)^\s*(?:[$>]\s*)?((?:[.]/|python3?\b|npm\b|npx\b|uvx?\b|git\b|bash\b|sh\b|curl\b|pwsh\b|powershell\b)[^\n]{0,150})"
)
EXECUTABLE = {
    ".sh",
    ".py",
    ".js",
    ".mjs",
    ".ps1",
    ".bat",
    ".cmd",
    ".exe",
    ".so",
    ".dll",
    ".rb",
    ".wasm",
}


def project_area(path: Path):
    for marker, area in (
        ("gradlew", "android"),
        ("wxt.config.ts", "browser"),
        ("Cargo.toml", "desktop"),
        ("Dockerfile", "infrastructure"),
        ("package.json", "ui"),
    ):
        if (path / marker).exists():
            return area
    return "desktop"


EVIDENCE = json.loads(
    (Path(__file__).resolve().parents[1] / "config/skill-evidence.json").read_bytes()
)
DEPENDENCIES = {
    "playwright": ("node", "npx"),
    "playwright-interactive": ("node",),
    "screenshot": ("python3",),
    "gh-fix-ci": ("gh",),
    "cloudflare-deploy": ("node",),
    "jetpack-compose-performance": ("java",),
}


def recommendations(area, installed, collections, project=False, *, today=None):
    result = []
    today = today or date.today()
    for group, sources in SOURCES.items():
        if project and group != area:
            continue
        for name, benefit in sources:
            evidence = EVIDENCE[name]
            repo = evidence["source"]
            url = f"https://github.com/{repo}/blob/{evidence['revision']}/{evidence['path']}"
            age = (today - date.fromisoformat(evidence["updated"])).days
            tokens = (evidence["guide_chars"] + 3) // 4
            coverage = name in installed or (
                name.startswith("playwright") and "chrome-toolkit" in installed
            )
            missing = [
                tool for tool in DEPENDENCIES.get(name, ()) if not shutil.which(tool)
            ]
            examples = evidence["procedure_examples"]
            risk = evidence["runnable_files"]
            same_area = area == group
            in_collection = name in collections.get(area, ())
            factors = {
                "project": 12 * same_area,
                "collection": 5 * in_collection,
                "publisher": 3 * (repo in ("openai/skills", "android/skills")),
                "domain": 3 * (repo == "android/skills" and same_area),
                "freshness": 3 if age <= 90 else 1 if age <= 365 else -3,
                "procedures": min(3, examples),
                "context": -min(4, tokens // 2000),
                "overlap": -9 * coverage,
                "tools": -3 * len(missing),
                "code": -min(4, risk * 2),
            }
            why = [
                benefit,
                f"Publisher catalog • {repo} • {group} • updated {evidence['updated']}",
                f"Guide ~{tokens:,} tokens • {examples} procedure markers • {evidence['file_count']} files",
                f"Review {risk} executable or script files"
                if risk
                else "No executable files in the source snapshot",
            ]
            if same_area:
                why.append("Matches this project")
            if in_collection:
                why.append("In your selected collection")
            if coverage:
                why.append("Review overlap with installed skills")
            if missing:
                why.append("Check local tooling • " + ", ".join(missing))
            why.append(
                "Preview the recorded revision for exact files and command examples. Review and stage separately."
            )
            result.append(
                {
                    "title": name,
                    "source": repo,
                    "description": "\\n".join(why),
                    "id": url,
                    "url": url,
                    "rank": sum(factors.values()),
                    "evidence": factors,
                    "group": group,
                }
            )
    return sorted(result, key=lambda item: (-item["rank"], item["title"]))


def inventory(section, area, groups, data, pins):
    installed = data["skills"]
    if section.startswith("Recommended"):
        return recommendations(area, installed, groups, "Project" in section)
    names = groups.get(area, []) if section == "Collections" else sorted(installed)
    rows = []
    catalog = {item["title"]: item for item in recommendations(area, installed, groups)}
    missing = set(data.get("missing_pins", []))
    for name in names:
        pin = pins.get(name)
        summary = data.get("skill_sources", {}).get(name, "Local source")
        status = installed.get(name, "Available")
        notes = [str(summary)]
        url = ""
        if pin:
            url = f"https://github.com/{pin['source']}/blob/{pin['revision']}/{pin['path']}"
            state = "Missing files" if name in missing else "Pinned revision"
            notes.extend(
                [
                    url,
                    "File digest • " + pin["sha256"],
                    "Use Updates to check the upstream source.",
                ]
            )
        elif name not in installed and name in catalog:
            rows.append(catalog[name])
            continue
        else:
            state = (
                "Personal or package source"
                if name in data.get("skill_sources", {})
                else "Review local source"
            )
        if section == "Health and Quality":
            notes.append("Invocation • " + str(status))
            if name in missing:
                notes.append(
                    "Enabled but missing. Review the pinned revision before restoring."
                )
            if name in catalog:
                notes.append("Catalog comparison • " + catalog[name]["description"])
            elif not pin:
                notes.append(
                    "Review this skill at its tracked source. No public catalog check ran."
                )
            if status in ("auto", "automatic", "implicit"):
                notes.append(
                    "Automatic invocation enabled. Review its permissions and startup cost."
                )
        rows.append(
            {
                "title": name,
                "id": url,
                "url": url,
                "source": f"{status} · {state}",
                "description": "\\n".join(notes),
            }
        )
    return rows


def evaluate(folder, files, source, installed, name):
    guide = (folder / "SKILL.md").read_text(encoding="utf-8", errors="replace")
    executables = [
        file
        for file in files
        if file.startswith("scripts/")
        or Path(file).suffix.lower() in EXECUTABLE
        or (folder / file).stat().st_mode & 0o111
    ]
    commands = list(dict.fromkeys(COMMAND.findall(guide)))
    known = source in ("openai/skills", "android/skills")
    return [
        "Review before installation",
        "Staging adds a draft. Applying records a revision and file digest and installs to the selected skills folder.",
        "Manual invocation is the default. Review command examples, linked skills and executable files.",
        "Publisher catalog" if known else "Third-party source • verify the maintainer",
        (
            "Already installed • compare overlapping instructions"
            if name in installed
            else "New skill • review scope, file access and invocation policy"
        ),
        f"Guide size ~{(len(guide) + 3) // 4:,} tokens (rough estimate)",
        "Procedure examples found"
        if commands or "```" in guide
        else "Check that the guidance is actionable",
        "Review executable files • " + ", ".join(executables)
        if executables
        else "No executable files detected",
        *("Command example • " + command for command in commands),
        "Review all files for indirect commands and side effects. No commands ran during preview.",
    ]


def collections_at(root):
    file = root / "collections/projects.json"
    if not file.is_file():
        return {}
    return json.loads(file.read_text(encoding="utf8")).get("collections", {})
