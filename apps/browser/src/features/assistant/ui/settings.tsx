import { PythonSettings } from "./python-settings";
import { WorkspaceSettings } from "./workspace-settings";
import { programReadable } from "../domain/tools";
import { useEffect, useState } from "react";
import { zodResponsesFunction } from "openai/helpers/zod";
import { Checkbox } from "../../../ui/checkbox";
import { Select } from "../../../ui/select";
import { Input } from "../../../ui/input";
import { readAiProviderProfile, efforts } from "../../ai-provider/public";
import { catalog } from "../adapters/catalog";
import { codexTools } from "../adapters/codex";
import { chatStore } from "../adapters/conversations";
import {
  apiPrompt,
  codexPrompt,
  assistantInstructions,
  codexDefinition,
} from "../domain/instructions";
import {
  saveControls,
  toggleTool,
  selected,
  libraryPermissions,
  grant,
  type Controls,
} from "../adapters/controls";
import { useControls } from "./use-controls";

type Format = "api" | "direct" | "codex";
type Entry = ReturnType<ReturnType<typeof catalog>["entries"]>[number];
function Definition({ entry, format }: { entry: Entry; format: Format }) {
  const [status, setStatus] = useState("Copy JSON");
  const { name, description, schema } = entry;
  const definition =
    format === "codex"
      ? codexDefinition(entry)
      : {
          ...zodResponsesFunction({ name, description, parameters: schema }),
          ...(format === "api"
            ? {
                allowed_callers: programReadable(entry)
                  ? ["direct", "programmatic"]
                  : ["direct"],
              }
            : {}),
        };
  const json = JSON.stringify(definition, null, 2);
  return (
    <>
      <button
        onClick={() =>
          void navigator.clipboard.writeText(json).then(
            () => {
              setStatus("Copied");
            },
            () => {
              setStatus("Copy failed");
            },
          )
        }
      >
        {status}
      </button>
      <pre aria-label={name + " JSON"}>
        {json
          .split(
            /("(?:[^"\\]|\\.)*"(?=\s*:)|"(?:[^"\\]|\\.)*"|true|false|null|-?\d+(?:\.\d+)?)/g,
          )
          .map((token, i, tokens) =>
            i % 2 ? (
              <span
                key={i}
                className={
                  tokens[i + 1]?.startsWith(":")
                    ? "json-key"
                    : token.startsWith('"')
                      ? "json-string"
                      : "json-value"
                }
              >
                {token}
              </span>
            ) : (
              token
            ),
          )}
      </pre>
    </>
  );
}

async function defaults() {
  const profile = await readAiProviderProfile();
  const store = await chatStore(profile);
  return {
    store,
    settings: profile.settings,
    prefs: await store.preferences(),
  };
}

function Prompt({
  kind,
  values,
  mode,
  save,
}: {
  kind: "api" | "codex";
  values: Controls;
  mode: "tab" | "all";
  save: (change: Partial<Controls>) => Promise<void>;
}) {
  const builtin = kind === "api" ? apiPrompt : codexPrompt;
  const current = values[kind] || builtin;
  const [draft, setDraft] = useState(current);
  const [preview, setPreview] = useState("web");
  return (
    <details id="assistant-prompt">
      <summary>
        {kind === "api" ? "System prompt" : "Codex developer instructions"} ·{" "}
        {values[kind] ? "Custom" : "Built in"}
      </summary>
      <p>
        Applies to all providers of this type on this device. Avoid secrets.
        Custom text replaces the built-in instructions and stays fixed across
        upgrades.
      </p>
      {kind === "api" && (
        <p>
          Browser Mods fills {"{{context}}"} with the current tab and scope on
          each turn. If omitted, it goes first.
        </p>
      )}
      <textarea
        aria-label="Prompt text"
        rows={14}
        maxLength={32000}
        value={draft}
        onChange={(e) => {
          setDraft(e.currentTarget.value);
        }}
      />
      <div className="assistant-line">
        <button
          disabled={!draft.trim() || draft === current}
          onClick={() => void save({ [kind]: draft === builtin ? "" : draft })}
        >
          Save prompt
        </button>
        <button
          onClick={() => {
            setDraft(builtin);
            void save({ [kind]: "" });
          }}
        >
          Restore built-in
        </button>
      </div>
      <details>
        <summary>Built-in instructions</summary>
        <pre>{builtin}</pre>
      </details>
      {kind === "api" && (
        <details>
          <summary>Preview with context</summary>
          <Select
            aria-label="Page context"
            value={preview}
            onValueChange={setPreview}
            options={[
              ["web", "Current web tab"],
              ["previous", "Protected page with previous tab"],
              ["none", "No attached tab"],
            ]}
          />
          <pre>
            {assistantInstructions(
              mode,
              preview !== "none",
              preview === "web",
              preview === "previous",
              draft,
            )}
          </pre>
        </details>
      )}
    </details>
  );
}

export function AssistantSettings() {
  const access = useControls();
  const [data, setData] = useState<Awaited<ReturnType<typeof defaults>>>();
  const [tools] = useState(() =>
    catalog(1, "all", undefined, new AbortController().signal, () => {}),
  );
  const [format, setFormat] = useState<Format>("api");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [notice, setNotice] = useState("");
  const [expanded, setExpanded] = useState("");
  useEffect(() => {
    void defaults()
      .then(setData)
      .catch(() => {
        setNotice("Could not load provider defaults.");
      });
  }, []);
  async function update(task: Promise<void>) {
    try {
      await task;
      setData(await defaults());
      setNotice("Saved on this device.");
    } catch {
      setNotice("Could not save changes.");
    }
  }
  const save = (change: Partial<Controls>) => update(saveControls(change));
  if (!access) return <p>Loading tools…</p>;
  const { values, permissions } = access;
  const entries = format === "codex" ? codexTools(tools) : tools.entries();
  const enabled = entries.filter(
    (t) =>
      selected(t.name, values) &&
      (!t.name.startsWith("python_") || values.python),
  );
  const filtered = entries.filter(
    (t) =>
      (filter === "all" ||
        (filter === "enabled"
          ? enabled.includes(t)
          : filter === "disabled"
            ? !enabled.includes(t)
            : filter === t.access)) &&
      [t.name, t.group, t.description]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const groups = [...new Set(filtered.map((t) => t.group))];
  const kind = format === "codex" ? "codex" : "api";
  return (
    <div className="assistant-config">
      <p>
        Changes apply to the next sidebar request on this device. Start a new
        Codex thread to refresh its tool list. Native Codex tools and separate
        agent sessions have their own controls.
      </p>
      <div className="assistant-line">
        <Select
          aria-label="Definition format"
          value={format}
          onValueChange={(v) => {
            setFormat(v === "codex" || v === "direct" ? v : "api");
          }}
          options={[
            ["api", "Responses · programmatic"],
            ["direct", "Responses · direct only"],
            ["codex", "Codex"],
          ]}
        />
        <a href="#AI%20provider">AI provider settings</a>
      </div>
      <div role="status">{notice}</div>
      {data && kind === "api" && (
        <details id="assistant-defaults">
          <summary>
            Sidebar defaults ·{" "}
            {data.prefs.mode === "all" ? "All tabs" : "This tab"} ·{" "}
            {data.prefs.model || data.settings.model || "Task model"}
          </summary>
          <p>
            For the active API profile. Reopen an existing sidebar to pick up
            scope and approval changes. Site permissions still apply.
          </p>
          <div className="assistant-defaults">
            <label>
              Scope
              <Select
                aria-label="Default scope"
                value={data.prefs.mode}
                onValueChange={(v) =>
                  void update(data.store.saveMode(v === "all" ? "all" : "tab"))
                }
                options={[
                  ["tab", "This tab"],
                  ["all", "All tabs"],
                ]}
              />
            </label>
            <label>
              Approval
              <Select
                aria-label="Default approval"
                value={data.prefs.permissionMode}
                onValueChange={(v) =>
                  void update(
                    data.store.savePermissionMode(
                      v === "full" ? "full" : "manual",
                    ),
                  )
                }
                options={[
                  ["manual", "Manual approval"],
                  ["full", "Full access"],
                ]}
              />
            </label>
            <label>
              Model
              <Select
                aria-label="Default model"
                value={data.prefs.model || "inherit"}
                onValueChange={(v) =>
                  void update(data.store.saveModel(v === "inherit" ? null : v))
                }
                options={[
                  ["inherit", "Task model"],
                  ...data.settings.models.map((m) => [m, m] as const),
                ]}
              />
            </label>
            <label>
              Service tier
              <Select
                aria-label="Default tier"
                value={data.prefs.tier}
                onValueChange={(v) =>
                  void update(data.store.saveServiceTier(v))
                }
                options={[
                  ["inherit", "Provider default"],
                  ["default", "Standard"],
                  ["flex", "Flex"],
                  ["priority", "Priority"],
                  ["ultrafast", "Ultrafast"],
                ]}
              />
            </label>
            <label>
              Reasoning
              <Select
                aria-label="Default effort"
                value={data.prefs.effort}
                onValueChange={(v) =>
                  void update(data.store.saveReasoningEffort(v))
                }
                options={[
                  ["inherit", "Default effort"],
                  ...efforts.map((m) => [m, m] as const),
                ]}
              />
            </label>
          </div>
        </details>
      )}
      <Prompt
        key={kind + values[kind]}
        kind={kind}
        values={values}
        mode={data?.prefs.mode ?? "tab"}
        save={save}
      />
      {kind === "api" && (
        <details>
          <summary>
            Programmatic tool calling ·{" "}
            {values.programmatic ? "Enabled when supported" : "Disabled"}
          </summary>
          <label className="check">
            <Checkbox
              checked={values.programmatic}
              onCheckedChange={(v) => void save({ programmatic: v === true })}
            />
            Let the provider combine read tools in a program
          </label>
          <p>
            Turn off to send direct function calls only. Choose Responses ·
            direct only above to inspect that format.
          </p>
          <pre>
            <span className="json-key">{'{ "type": '}</span>
            <span className="json-string">{'"programmatic_tool_calling"'}</span>
            {" }"}
          </pre>
          <button
            onClick={() =>
              void navigator.clipboard
                .writeText(
                  JSON.stringify(
                    { type: "programmatic_tool_calling" },
                    null,
                    2,
                  ),
                )
                .then(
                  () => {
                    setNotice("Copied");
                  },
                  () => {
                    setNotice("Copy failed");
                  },
                )
            }
          >
            Copy JSON
          </button>
        </details>
      )}
      <WorkspaceSettings
        enabled={values.memory}
        network={values.workspaceNetwork}
        save={save}
      />
      <PythonSettings installed={values.python} />
      <fieldset id="assistant-tools">
        <legend>
          Browser tools · {enabled.length} of {entries.length} enabled
        </legend>
        <p>
          Switches affect both sidebar providers. Expand a tool to inspect the
          selected request format. Enabling a tool allows the provider to
          receive its results.
        </p>
        <div className="assistant-line">
          <Input
            aria-label="Search tools"
            placeholder="Search tools and descriptions"
            value={query}
            onChange={(e) => {
              setQuery(e.currentTarget.value);
            }}
          />
          <Select
            aria-label="Filter tools"
            value={filter}
            onValueChange={setFilter}
            options={[
              ["all", "All tools"],
              ["enabled", "Enabled"],
              ["disabled", "Disabled"],
              ["read", "Read only"],
              ["routine", "Routine"],
              ["review", "Review"],
            ]}
          />
        </div>
        {!groups.length && <p>No matching tools.</p>}
        <div
          className="assistant-settings-tools"
          role="region"
          tabIndex={0}
          aria-label="Browser tool permissions"
        >
          {groups.map((group) => (
            <section key={group}>
              <h3>{group}</h3>
              {group === "Browser library" && (
                <p>
                  Requires All tabs and Chrome permission. History omits URL
                  queries and fragments. Disabling a tool keeps the permission
                  available to other mods.
                </p>
              )}
              {filtered
                .filter((t) => t.group === group)
                .map((t) => {
                  const permission = libraryPermissions.get(t.name);
                  const missing =
                    permission && !permissions.includes(permission);
                  const on = enabled.includes(t);
                  const open = expanded === t.name;
                  return (
                    <div className="assistant-tool" key={t.name}>
                      <div className="assistant-line">
                        <Checkbox
                          aria-label={"Enable " + t.name}
                          disabled={
                            t.name.startsWith("python_") && !values.python
                          }
                          checked={on}
                          onCheckedChange={(v) => {
                            void update(toggleTool(t.name, v === true));
                          }}
                        />
                        <button
                          aria-expanded={open}
                          onClick={() => {
                            setExpanded(open ? "" : t.name);
                          }}
                        >
                          {open ? "▾" : "▸"} {t.name}
                        </button>
                        <small>
                          {t.access === "read"
                            ? "Read only"
                            : t.access === "review"
                              ? "Review"
                              : "Routine"}{" "}
                          ·{" "}
                          {t.name.startsWith("python_") && !values.python
                            ? "Install offline Python above"
                            : !on
                              ? "Disabled"
                              : missing
                                ? "Permission needed"
                                : permission
                                  ? "Enabled in All tabs"
                                  : "Enabled"}
                        </small>
                        {permission && missing && on && (
                          <button
                            onClick={() =>
                              void grant(permission).then((ok) => {
                                setNotice(
                                  ok
                                    ? "Permission granted."
                                    : "Permission declined.",
                                );
                              })
                            }
                          >
                            Allow {permission}
                          </button>
                        )}
                      </div>
                      <p className="muted">{t.description}</p>
                      {open && (
                        <Definition key={format} entry={t} format={format} />
                      )}
                    </div>
                  );
                })}
            </section>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
