import { useEffect, useRef, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import {
  loadPlaybackOptions,
  playbackAccess,
  requestPlaybackAccess,
  savePlaybackOptions,
  watchPlaybackAccess,
} from "../adapters/options";
import {
  actionLabels,
  defaults,
  inRange,
  maxSiteRules,
  mergeRules,
  ruleId,
  validKey,
  normalizePattern,
  type KeyMode,
  type Overlay,
  type ShortcutRule,
  validRate,
  type PlaybackSettings,
  type SiteRule,
} from "../domain/settings";
import { playbackIndicator } from "../adapters/hud";
import { importedKeys, previewImport } from "../domain/import";
import { modeLabels, PlaybackSiteRules } from "./site-rules";

const fields = [
  ["rate", "Default speed (×)", 0.07, 16],
  ["preferred", "Preferred speed (×)", 0.07, 16],
  ["rateStep", "Speed step (×)", 0.01, 16],
  ["seekStep", "Seek step (seconds)", 0.1, 600],
] as const;

type NumericField = (typeof fields)[number][0];
type ImportPreview = ReturnType<typeof previewImport>;
const bindings = Object.keys(
  defaults.keys,
) as (keyof PlaybackSettings["keys"])[];

function speedPreview(settings: ImportPreview["settings"]) {
  return [
    ...fields.flatMap(([key, label]) =>
      settings[key] === undefined ? [] : [`${label} · ${settings[key]}`],
    ),
    ...(settings.remember === undefined
      ? []
      : [`Remember speed · ${settings.remember ? "On" : "Off"}`]),
    ...(settings.audio === undefined
      ? []
      : [`Audio controls · ${settings.audio ? "On" : "Off"}`]),
  ];
}

export function PlaybackSpeedSettings({
  mediaEnabled,
}: {
  mediaEnabled: boolean;
}) {
  const [draft, setDraft] = useState<PlaybackSettings>();
  const [numeric, setNumeric] = useState<Partial<Record<NumericField, string>>>(
    {},
  );
  const [presets, setPresets] = useState("");
  const [rules, setRules] = useState<SiteRule[]>([]);
  const [access, setAccess] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [imported, setImported] = useState<ImportPreview>();
  const [importBindings, setImportBindings] = useState(false);
  const [importSpeeds, setImportSpeeds] = useState(true);
  const fileRequest = useRef(0);
  const working = useRef(false);

  function receive(settings: PlaybackSettings) {
    setDraft(settings);
    setNumeric({});
    setPresets(settings.presets.join(", "));
  }

  useEffect(() => {
    let active = true;
    void loadPlaybackOptions()
      .then(({ settings, rules }) => {
        if (!active) return;
        receive(settings);
        setRules(rules);
      })
      .catch(() => {
        if (active) setError("Could not read Playback Speed settings.");
      });
    const readAccess = () => {
      void playbackAccess()
        .then((allowed) => {
          if (active) setAccess(allowed);
        })
        .catch(() => {});
    };
    const unwatch = watchPlaybackAccess(readAccess);
    readAccess();
    return () => {
      active = false;
      unwatch();
      ++fileRequest.current;
    };
  }, []);

  async function save(settings?: PlaybackSettings, next?: SiteRule[]) {
    if (working.current) return false;
    working.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await savePlaybackOptions(settings, next);
      if (settings) receive(settings);
      if (next) setRules(next);
      setNotice("Saved to this profile.");
      return true;
    } catch {
      setError("Could not save Playback Speed settings.");
      return false;
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  function validated() {
    if (!draft) return;
    const next = { ...draft };
    for (const [key, label, min, max] of fields) {
      const value =
        numeric[key] === undefined ? draft[key] : Number(numeric[key]);
      if (!inRange(value, min, max)) {
        setError(`${label} must be between ${min} and ${max}.`);
        return;
      }
      next[key] = value;
    }
    const speeds = presets.trim()
      ? presets.split(",").map((value) => Number(value.trim()))
      : [];
    if (speeds.length > 8 || !speeds.every(validRate)) {
      setError(
        "Enter up to eight presets from 0.07× to 16×, separated by commas.",
      );
      return;
    }
    next.presets = [...new Set(speeds)];
    const keys = Object.values(draft.keys).filter(Boolean);
    if (!keys.every(validKey) || new Set(keys).size !== keys.length) {
      setError("Give each action a different key, or leave the binding blank.");
      return;
    }
    const seen = new Set<string>();
    next.shortcutRules = [];
    for (const rule of draft.shortcutRules) {
      const pattern = normalizePattern(rule.pattern);
      if (!pattern || seen.has(pattern + ":" + String(rule.subdomains))) {
        setError(
          "Use a valid, unique domain or URL prefix for each shortcut rule.",
        );
        return;
      }
      seen.add(pattern + ":" + String(rule.subdomains));
      const keys = Object.values(rule.keys ?? {}).filter(Boolean);
      if (!keys.every(validKey) || new Set(keys).size !== keys.length) {
        setError("Give each shortcut a different key on " + pattern + ".");
        return;
      }
      next.shortcutRules.push({ ...rule, pattern });
    }
    return next;
  }

  async function loadFile(file: File | undefined) {
    const request = ++fileRequest.current;
    setImported(undefined);
    setImportBindings(false);
    setImportSpeeds(true);
    setError("");
    if (!file) return;
    try {
      if (file.size > 256_000)
        throw Error("Choose a Video Speed Controller export under 256 KB.");
      const text = await file.text();
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw Error("Could not read this settings JSON.");
      }
      const preview = previewImport(raw);
      if (request === fileRequest.current) setImported(preview);
    } catch (failure) {
      if (request === fileRequest.current)
        setError(
          failure instanceof Error
            ? failure.message
            : "Could not read the export.",
        );
    }
  }

  async function applyImport() {
    const current = validated();
    if (!current || !imported) return;
    const next = mergeRules(rules, imported.rules);
    if (next.length > maxSiteRules) {
      setError(
        `Remove rules before importing. This profile can hold ${maxSiteRules} playback site rules.`,
      );
      return;
    }
    if (
      await save(
        {
          ...current,
          ...(importSpeeds && imported.settings),
          keys: importBindings
            ? importedKeys(imported.keys)
            : { ...defaults.keys },
        },
        next,
      )
    )
      setImported(undefined);
  }

  return (
    <section aria-label="Playback Speed settings" className="playback-settings">
      <p>
        Use ↑ and ↓ to change speed, and ← and → to seek. The toolbar shows
        controls for the current player.
      </p>
      {!mediaEnabled && (
        <p role="status">Media tools are turned off in Media controls.</p>
      )}
      {draft && (
        <>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const settings = validated();
              if (settings) void save(settings);
            }}
          >
            <fieldset disabled={busy}>
              <legend>Playback</legend>
              <label className="check">
                <Checkbox
                  checked={draft.enabled}
                  onCheckedChange={(checked) => {
                    setDraft({ ...draft, enabled: checked === true });
                  }}
                />{" "}
                Enable Playback Speed
              </label>
              <div className="playback-grid">
                <div className="field">
                  <label htmlFor="playback-site-mode">Site access mode</label>
                  <Select
                    id="playback-site-mode"
                    value={draft.mode}
                    options={[
                      ["blacklist", "Blacklist"],
                      ["whitelist", "Whitelist"],
                    ]}
                    onValueChange={(mode) => {
                      if (mode === "blacklist" || mode === "whitelist")
                        setDraft({ ...draft, mode });
                    }}
                  />
                </div>
                {fields.map(([key, label, min, max]) => (
                  <label className="field" key={key}>
                    {label}
                    <Input
                      type="number"
                      min={min}
                      max={max}
                      step="any"
                      required
                      value={numeric[key] ?? draft[key]}
                      onChange={(event) => {
                        setNumeric({ ...numeric, [key]: event.target.value });
                      }}
                    />
                  </label>
                ))}
                <label className="field">
                  Speed presets
                  <Input
                    value={presets}
                    placeholder="1, 1.5, 2"
                    maxLength={100}
                    onChange={(event) => {
                      setPresets(event.target.value);
                    }}
                  />
                </label>
              </div>
              <label className="check">
                <Checkbox
                  checked={draft.audio}
                  onCheckedChange={(checked) => {
                    setDraft({ ...draft, audio: checked === true });
                  }}
                />{" "}
                Control audio players
              </label>
              <label className="check">
                <Checkbox
                  checked={draft.remember}
                  onCheckedChange={(checked) => {
                    setDraft({ ...draft, remember: checked === true });
                  }}
                />{" "}
                Remember the last chosen speed on this device
              </label>
              <Mode
                value={draft.shortcutMode}
                change={(shortcutMode) => {
                  setDraft({ ...draft, shortcutMode });
                }}
              />
              <p className="muted">
                {draft.shortcutMode === "override"
                  ? "Playback keys suppress the site’s shortcuts when they control a player."
                  : draft.shortcutMode === "both"
                    ? "Playback keys also run the site’s shortcuts."
                    : "Only the site handles playback keys."}{" "}
                Customize keys and exceptions under In-page shortcuts.
              </p>
              <details id="playback-shortcuts">
                <summary>In-page shortcuts</summary>
                <p className="muted">
                  Focus a field and press a key. Backspace clears it. Chrome’s
                  Keyboard shortcuts page can assign modifier shortcuts to the
                  same actions.
                </p>
                <Keys
                  keys={draft.keys}
                  change={(keys) => {
                    setDraft({ ...draft, keys });
                  }}
                />
                <h3>Site shortcut rules</h3>
                <p className="muted">
                  Leave keys to the page to exclude a site without changing its
                  playback speed. A matching page rule takes priority over
                  embedded players. More specific paths win. Reload already open
                  pages for the earliest key capture.
                </p>
                {draft.shortcutRules.map((rule, i) => {
                  const change = (patch: Partial<ShortcutRule>) => {
                    setDraft({
                      ...draft,
                      shortcutRules: draft.shortcutRules.map((r, index) =>
                        index === i ? { ...r, ...patch } : r,
                      ),
                    });
                  };
                  return (
                    <fieldset key={i}>
                      <legend>Shortcut rule {i + 1}</legend>
                      <label className="field">
                        Domain or URL prefix
                        <Input
                          placeholder="example.com or https://example.com/watch"
                          value={rule.pattern}
                          onChange={(e) => {
                            change({ pattern: e.currentTarget.value });
                          }}
                        />
                      </label>
                      <label className="check">
                        <Checkbox
                          checked={rule.subdomains}
                          onCheckedChange={(v) => {
                            change({ subdomains: v === true });
                          }}
                        />
                        Include subdomains
                      </label>
                      <Mode
                        value={rule.mode}
                        change={(mode) => {
                          change({ mode });
                        }}
                      />
                      {rule.mode !== "page" && (
                        <>
                          <label className="check">
                            <Checkbox
                              checked={!!rule.keys}
                              onCheckedChange={(v) => {
                                change({
                                  keys:
                                    v === true ? { ...draft.keys } : undefined,
                                });
                              }}
                            />
                            Use custom keys on this site
                          </label>
                          {rule.keys && (
                            <Keys
                              keys={rule.keys}
                              change={(keys) => {
                                change({ keys });
                              }}
                            />
                          )}
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setDraft({
                            ...draft,
                            shortcutRules: draft.shortcutRules.filter(
                              (_, index) => index !== i,
                            ),
                          });
                        }}
                      >
                        Remove shortcut rule
                      </button>
                    </fieldset>
                  );
                })}
                <button
                  type="button"
                  disabled={draft.shortcutRules.length >= maxSiteRules}
                  onClick={() => {
                    setDraft({
                      ...draft,
                      shortcutRules: [
                        ...draft.shortcutRules,
                        { pattern: "", subdomains: true, mode: "page" },
                      ],
                    });
                  }}
                >
                  Add shortcut rule
                </button>
              </details>
              <OverlayOptions
                value={draft.overlay}
                change={(overlay) => {
                  setDraft({ ...draft, overlay });
                }}
              />

              <button type="submit">Save playback settings</button>
            </fieldset>
          </form>
          {draft.enabled && !access && draft.mode === "blacklist" && (
            <div className="playback-buttons">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setError("");
                  void requestPlaybackAccess()
                    .then((allowed) => {
                      if (!allowed) setError("Website access was declined.");
                    })
                    .catch(() => {
                      setError("Could not grant website access.");
                    });
                }}
              >
                Allow on all websites
              </button>
              <span className="muted">
                You can also grant access to individual sites below.
              </span>
            </div>
          )}
          <PlaybackSiteRules
            rules={rules}
            busy={busy}
            save={(next) => save(undefined, next)}
          />
          <details id="playback-import">
            <summary>Import Video Speed Controller settings</summary>
            <label className="field">
              Video Speed Controller export
              <Input
                type="file"
                accept=".json,application/json"
                disabled={busy}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  void loadFile(file);
                }}
              />
            </label>
            {imported && (
              <div className="playback-import-preview">
                <p>Review changes to the selected profile.</p>
                {imported.rules.length > 0 && (
                  <details>
                    <summary>{imported.rules.length} site rules</summary>
                    <ul>
                      {imported.rules.map((rule) => (
                        <li key={ruleId(rule)}>
                          {rule.pattern} · {modeLabels[rule.mode]}
                          {rule.rate === undefined ? "" : ` · ${rule.rate}×`}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {speedPreview(imported.settings).length > 0 && (
                  <>
                    <label className="check">
                      <Checkbox
                        checked={importSpeeds}
                        onCheckedChange={(checked) => {
                          setImportSpeeds(checked === true);
                        }}
                      />{" "}
                      Import playback preferences
                    </label>
                    <ul>
                      {speedPreview(imported.settings).map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </>
                )}
                <label className="check">
                  <Checkbox
                    disabled={!Object.keys(imported.keys).length}
                    checked={importBindings}
                    onCheckedChange={(checked) => {
                      setImportBindings(checked === true);
                    }}
                  />{" "}
                  Replace the arrow defaults with imported bindings
                </label>
                {Object.keys(imported.keys).length > 0 && (
                  <ul>
                    {bindings.flatMap((action) =>
                      imported.keys[action]
                        ? [
                            <li key={action}>
                              {actionLabels[action]} · {imported.keys[action]}
                            </li>,
                          ]
                        : [],
                    )}
                  </ul>
                )}
                {imported.skipped.length > 0 && (
                  <details>
                    <summary>Skipped items ({imported.skipped.length})</summary>
                    <ul>
                      {imported.skipped.map((item, index) => (
                        <li key={`${index}:${item}`}>{item}</li>
                      ))}
                    </ul>
                  </details>
                )}
                <div className="playback-buttons">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      void applyImport();
                    }}
                  >
                    Apply import
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setImported(undefined);
                    }}
                  >
                    Cancel import
                  </button>
                </div>
              </div>
            )}
          </details>
        </>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function Keys({
  keys,
  change,
}: {
  keys: PlaybackSettings["keys"];
  change: (keys: PlaybackSettings["keys"]) => void;
}) {
  return (
    <div className="playback-grid">
      {bindings.map((action) => (
        <label key={action} className="field">
          {actionLabels[action]}
          <Input
            readOnly
            value={keys[action].replace(/^(?:Key|Digit|Arrow)/, "")}
            placeholder="Unassigned"
            onKeyDown={(event) => {
              if (
                event.metaKey ||
                event.altKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.key === "Tab" ||
                event.key === "Escape"
              )
                return;
              if (
                event.key === "Backspace" ||
                event.key === "Delete" ||
                validKey(event.code)
              ) {
                event.preventDefault();
                change({
                  ...keys,
                  [action]:
                    event.key === "Backspace" || event.key === "Delete"
                      ? ""
                      : event.code,
                });
              }
            }}
          />
        </label>
      ))}
    </div>
  );
}
function Mode({
  value,
  change,
}: {
  value: KeyMode;
  change: (mode: KeyMode) => void;
}) {
  return (
    <label className="field">
      Shortcut behavior
      <Select
        aria-label="Shortcut behavior"
        value={value}
        options={[
          ["override", "Override page shortcuts"],
          ["both", "Run both shortcuts"],
          ["page", "Leave keys to the page"],
        ]}
        onValueChange={(v) => {
          change(v === "both" || v === "page" ? v : "override");
        }}
      />
    </label>
  );
}
const overlaySizes = [
  { label: "Small", size: 15, padding: 8 },
  {
    label: "Medium",
    size: defaults.overlay.size,
    padding: defaults.overlay.padding,
  },
  { label: "Large", size: 26, padding: 16 },
  { label: "Extra large", size: 34, padding: 22 },
];
function OverlayOptions({
  value,
  change,
}: {
  value: Overlay;
  change: (overlay: Overlay) => void;
}) {
  const preview = useRef<ReturnType<typeof playbackIndicator> | undefined>(
    undefined,
  );
  useEffect(() => () => preview.current?.clear(), []);
  const preset = overlaySizes.find(
    (entry) => entry.size === value.size && entry.padding === value.padding,
  );
  function show(next: Overlay) {
    const indicator = (preview.current ??= playbackIndicator());
    if (next.duration) indicator.show("1.5×", next);
    else indicator.show("+5 s", { ...next, duration: next.seekDuration });
  }
  function update(patch: Partial<Overlay>) {
    const next = { ...value, ...patch };
    change(next);
    show(next);
  }
  return (
    <details id="playback-overlay">
      <summary>Playback overlay</summary>
      <p>
        Set seconds from 0 to 120. Zero turns an indicator off.{" "}
        <a href="#Overlays">All overlays</a>
      </p>
      <div className="playback-grid">
        {(["duration", "seekDuration"] as const).map((key) => (
          <label className="field" key={key}>
            {key === "duration" ? "Speed" : "Seek"} duration (seconds)
            <Input
              type="number"
              min={0}
              max={120}
              step="any"
              value={value[key] / 1000}
              onChange={(e) => {
                const n = e.currentTarget.valueAsNumber;
                if (Number.isFinite(n) && n >= 0 && n <= 120)
                  update({ [key]: Math.round(n * 1000) });
              }}
            />
          </label>
        ))}
      </div>
      <label className="check">
        <Checkbox
          checked={value.enabled}
          onCheckedChange={(v) => {
            update({ enabled: v === true });
          }}
        />
        Show speed and seek changes
      </label>
      <label className="check">
        <Checkbox
          checked={value.icon}
          onCheckedChange={(v) => {
            update({ icon: v === true });
          }}
        />
        Show action icon
      </label>
      <div className="playback-grid">
        <label className="field">
          Overlay size
          <Select
            aria-label="Overlay size"
            value={preset?.label ?? ""}
            placeholder="Custom"
            options={overlaySizes.map(({ label }) => [label, label] as const)}
            onValueChange={(name) => {
              const choice = overlaySizes.find((entry) => entry.label === name);
              if (choice)
                update({ size: choice.size, padding: choice.padding });
            }}
          />
        </label>
        <label className="field">
          Position
          <Select
            aria-label="Overlay position"
            value={value.position}
            onValueChange={(v) => {
              update({
                position: v === "center" || v === "top" ? v : "bottom",
              });
            }}
            options={[
              ["bottom", "Bottom"],
              ["center", "Center"],
              ["top", "Top"],
            ]}
          />
        </label>
        <label className="field">
          Theme
          <Select
            aria-label="Overlay theme"
            value={value.theme}
            onValueChange={(v) => {
              update({ theme: v === "black" || v === "light" ? v : "dark" });
            }}
            options={[
              ["dark", "Midnight"],
              ["black", "Black"],
              ["light", "Light"],
            ]}
          />
        </label>
        {(
          [
            ["size", "Text size", 12, 42, 1, "px"],
            ["padding", "Padding", 6, 30, 1, "px"],
            ["opacity", "Background opacity", 20, 100, 1, "%"],
          ] as const
        ).map(([key, label, min, max, step, unit]) => (
          <label key={key} className="field">
            {label} · {value[key]} {unit}
            <Input
              type="range"
              aria-label={label}
              min={min}
              max={max}
              step={step}
              value={value[key]}
              onChange={(e) => {
                update({ [key]: Number(e.currentTarget.value) });
              }}
            />
          </label>
        ))}
      </div>
      <div className="playback-buttons">
        <button
          type="button"
          disabled={!value.enabled}
          onClick={() => {
            show(value);
          }}
        >
          Preview overlay
        </button>
        <button
          type="button"
          onClick={() => {
            update(defaults.overlay);
          }}
        >
          Reset overlay
        </button>
      </div>
    </details>
  );
}
