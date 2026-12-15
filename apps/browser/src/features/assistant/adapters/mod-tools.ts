import { z } from "zod";
import {
  captureModes,
  captureOutputs,
} from "../../../contracts/full-page-screenshot";
import { commands } from "../../../core/actions/catalog";
import {
  assistantCommandAccess,
  assistantCommands,
} from "../../../core/actions/assistant";
import { commandErrorMessage } from "../../../core/actions/errors";
import { recentActionLog } from "../../../platform/chrome/read-action-log";
import { createBrowserPort } from "../../../platform/chrome/browser";
import { sha256 } from "../../../platform/crypto/sha256";
import { openPageScripts } from "../../../platform/chrome/page-scripts";
import {
  readEditingProfile,
  writeProfileTarget,
} from "../../../platform/storage/settings-profiles";
import {
  loadRepairs,
  saveRepairs,
  siteStyle,
  styleProperties,
  styleColors,
  validateRepairs,
  automaticDarkReaderEnabled,
  saveAutomaticDarkSetting,
} from "../../dark-reader/public";
import { createPageImages } from "../../page-images/public";
import {
  normalizePattern,
  readPlaybackSettings,
  savePlaybackOptions,
} from "../../playback-speed/public";
import { readRdpRun } from "../../rdp-download/public";
import { getLoadSettings, saveLoadSettings } from "../../tab-load/public";
import { createTabSettings } from "../../tabs/public";
import { loadUrlRules } from "../../url-rules/public";
import {
  actionSection,
  optionsHash,
  readPreferences,
  savePreference,
  settings,
  searchSettings,
  settingsHelp,
  settingsPage,
  settingsPages,
  testUrl,
} from "../../workspace/public";
import {
  fail,
  noArguments,
  reference,
  succeed,
  type PreparedChange,
  type Tools,
} from "../domain/tools";
import { publicUrl, siteGrant, type Scope } from "./scope";
import { featureSettings } from "./feature-settings";

const group = "Browser Mods";
const sectionName = z.enum(settingsPages);
const commandId = z.string().min(1).max(100);
const query = z.string().trim().max(120).nullable();

function matches(text: string, query: string | null) {
  return !query || text.toLowerCase().includes(query.toLowerCase());
}

const rate = z.number().min(0.07).max(16);

async function profile() {
  return (await writeProfileTarget()) ?? "personal";
}

async function checkedChange<T>(
  preview: (before: T) => string,
  read: (target: string) => Promise<T>,
  apply: (target: string, before: T) => Promise<unknown>,
): Promise<PreparedChange> {
  const target = await profile();
  const before = await read(target);
  async function check() {
    if (
      (await profile()) !== target ||
      JSON.stringify(await read(target)) !== JSON.stringify(before)
    )
      throw Error(
        "This setting changed during review. Preview the change again.",
      );
  }
  return {
    preview: preview(before),
    version: await sha256(JSON.stringify(before)),
    check,
    async apply() {
      await check();
      return apply(target, before);
    },
  };
}

export function addModTools(tools: Tools, scope: Scope, windowId: number) {
  tools.add({
    group,
    name: "mods_find_settings",
    access: "read",
    schema: z.strictObject({ query }),
    description:
      "Find all Browser Mods settings pages and controls by label, keyword, or feature. Use null for every page.",
    run: ({ query }) => {
      const found = new Set(
        searchSettings(query ?? "").map((entry) => entry.page),
      );
      return Promise.resolve(
        succeed(
          settingsPages.filter(
            (page) =>
              found.has(page) ||
              matches(page + " " + settingsHelp[page], query) ||
              settingsPage(page).search.some(([control, label]) =>
                matches(control + " " + label, query),
              ),
          ),
        ),
      );
    },
  });
  tools.add({
    group,
    name: "mods_describe_feature",
    access: "read",
    schema: z.strictObject({ section: sectionName }),
    description:
      "Explain how a Browser Mods feature works. Return its Options section, control IDs, and whether current feature settings can be read.",
    run: ({ section }) =>
      Promise.resolve(
        succeed({
          feature: section,
          guide: settingsHelp[section],
          canReadSettings: !!featureSettings[section],
          controls: settingsPage(section).search.map(([id, label]) => ({
            id,
            label,
          })),
        }),
      ),
  });
  tools.add({
    group,
    name: "mods_read_settings",
    access: "read",
    schema: z.strictObject({ section: sectionName }),
    description:
      "Read supported live settings and operational state. Call mods_describe_feature for control IDs and guidance.",
    async run({ section }) {
      const read = featureSettings[section];
      if (!read)
        return fail(
          "This page’s controls can be opened in Options. Their values are not exposed.",
        );
      return succeed(await read());
    },
  });
  tools.add({
    group,
    name: "mods_open_settings",
    access: "routine",
    schema: z.strictObject({ section: sectionName }),
    description: "Open any Browser Mods settings section in a new tab.",
    async run({ section }) {
      await chrome.tabs.create({
        windowId,
        url: chrome.runtime.getURL("options.html") + optionsHash(section),
        active: false,
      });
      return succeed({ opened: section });
    },
  });
  tools.add({
    group,
    name: "mods_open_setting_control",
    access: "routine",
    schema: z.strictObject({ section: sectionName, control: reference }),
    description:
      "Open and focus a specific Options control. Get its exact ID from mods_describe_feature.",
    async run({ section, control }) {
      if (
        !settings.some((row) => row.page === section && row.control === control)
      )
        return fail(
          "This control does not belong to the requested settings section.",
        );
      await chrome.tabs.create({
        windowId,
        url:
          chrome.runtime.getURL("options.html") + optionsHash(section, control),
        active: false,
      });
      return succeed({ opened: section, control });
    },
  });
  tools.add({
    group,
    name: "mods_open_page_scripts",
    access: "routine",
    schema: z.strictObject({ tab: reference }),
    description:
      "Open a Browser Mods Page Scripts tab for the user when they ask to open it. Returns confirmation only. Use page_find_inline_scripts or page_read_inline_script for direct source inspection.",
    async run({ tab }) {
      const source = await scope.resolve(tab, true);
      await openPageScripts(
        createBrowserPort(chrome),
        { ...source, url: source.url ?? "" },
        source,
      );
      return succeed({ opened: "Page Scripts" });
    },
  });
  tools.add({
    group,
    name: "mods_open_images",
    access: "routine",
    schema: z.strictObject({ tab: reference }),
    description:
      "Open the Browser Mods image gallery for a tab. Use tab=current directly for the attached page. A different tab must be active in its window.",
    async run({ tab }) {
      const source = await scope.resolve(tab, true);
      const api = createBrowserPort(chrome);
      const window = await api.windows.get(source.windowId);
      if (!source.active || window.incognito)
        return fail("Focus this tab before opening its gallery.");
      const active = { ...source, url: source.url ?? "" };
      await createPageImages(api)(
        { window, active, tabs: [active], selected: [active] },
        undefined,
        source,
      );
      return succeed({ opened: "Image gallery" });
    },
  });
  tools.add({
    group,
    name: "mods_preview_url_rules",
    access: "read",
    schema: z.strictObject({ url: z.string().max(2000) }),
    description: "Preview how existing Browser Mods rules treat a web address.",
    async run({ url }) {
      if (!publicUrl(url)) return fail("Enter an HTTP or HTTPS address.");
      const preview = await testUrl({
        address: url,
        source: "",
        gesture: "address",
        script: "",
      });
      return succeed({
        ...preview,
        address: publicUrl(preview.address),
        steps: preview.steps.map(({ href, label }) => ({
          url: publicUrl(href),
          label,
        })),
        missing: [...preview.missing],
      });
    },
  });
  async function styleTarget(tab: string) {
    const source = await scope.resolve(tab, true);
    const host = URL.parse(source.url ?? "")?.hostname;
    const grant = siteGrant(source.url);
    if (!host || !siteStyle(host))
      throw Error(
        "Open an Amazon storefront or Gmail to repair its built-in dark style.",
      );
    if (!grant || !(await chrome.permissions.contains(grant)))
      throw Error("Grant access to this site first.");
    return host;
  }
  tools.add({
    group,
    name: "mods_read_site_style",
    access: "read",
    schema: z.strictObject({ tab: reference }),
    description:
      "Inspect the built-in Amazon or Gmail dark style and saved overrides for this tab’s hostname.",
    async run({ tab }) {
      const host = await styleTarget(tab);
      const target = await profile();
      return succeed({
        host,
        builtin: siteStyle(host),
        profile: target,
        rules: (await loadRepairs(target))[host] ?? [],
        properties: styleProperties,
        colors: styleColors,
      });
    },
  });
  tools.add({
    group,
    name: "mods_set_site_style",
    access: "review",
    schema: z.strictObject({
      tab: reference,
      host: z.string(),
      rules: z
        .array(
          z.strictObject({
            selector: z.string(),
            property: z.enum(styleProperties),
            value: z.string(),
          }),
        )
        .max(30),
    }),
    description:
      "Replace all dark style overrides on this exact hostname after review. Preserve unrelated rules. Empty rules restore the built-in style. Use simple tag, .class or #id selectors below html, joined by spaces or ' > ', up to five parts. Values are palette names from mods_read_site_style or #RRGGBB.",
    async run({ tab, host, rules }) {
      const validated = validateRepairs(rules);
      return checkedChange<{ target: string; rules: typeof validated }>(
        (before) =>
          `Replace dark mode overrides for ${host} (profile ${before.target}).\nBefore: ${JSON.stringify(before.rules)}\nAfter: ${validated.length ? JSON.stringify(validated) : "Restore built-in style"}`,
        async (target) => {
          if ((await styleTarget(tab)) !== host)
            throw Error("The hostname does not match this tab.");
          return { target, rules: (await loadRepairs(target))[host] ?? [] };
        },
        async (target) => saveRepairs(host, validated, target),
      );
    },
  });
  tools.add({
    group,
    name: "mods_title_rule",
    access: "review",
    schema: z.strictObject({
      tab: reference,
      title: z.string().trim().min(1).max(180),
    }),
    description:
      "Create a Browser Mods tab-title rule for the exact current hostname of a tab.",
    async run({ tab, title }) {
      const source = await scope.resolve(tab, true);
      const host = URL.parse(source.url ?? "")?.hostname;
      const grant = siteGrant(source.url);
      if (!host || !grant || !(await chrome.permissions.contains(grant)))
        return fail("Grant access to this site first.");
      return checkedChange(
        () => `Set the tab title on ${host} to “${title}”.`,
        loadUrlRules,
        async (profile, before) => {
          await scope.resolve(tab, true);
          const reply: unknown = await chrome.runtime.sendMessage({
            type: "mods.assistant.urlTitleRule",
            existing: JSON.stringify(before),
            profile,
            value: {
              kind: "title",
              scope: "domain",
              source: host,
              subdomains: false,
              exceptions: [],
              enabled: true,
              title,
            },
          });
          if (
            !reply ||
            typeof reply !== "object" ||
            !("ok" in reply) ||
            reply.ok !== true
          )
            throw Error(
              reply &&
                typeof reply === "object" &&
                "error" in reply &&
                typeof reply.error === "string"
                ? reply.error
                : "Could not save the title rule.",
            );
          return { host, title };
        },
      );
    },
  });
  tools.add({
    group,
    name: "mods_playback_defaults",
    access: "review",
    schema: z.strictObject({
      speed: rate.nullable(),
      preferred: rate.nullable(),
    }),
    description:
      "Set saved default speed and/or preferred playback speed. Use null for values to leave unchanged.",
    async run({ speed, preferred }) {
      if (speed === null && preferred === null)
        return fail("Specify a playback speed.");
      return checkedChange(
        ({ settings }) =>
          [
            speed === null
              ? ""
              : `Default playback speed ${settings.rate}× → ${speed}×`,
            preferred === null
              ? ""
              : `Preferred speed ${settings.preferred}× → ${preferred}×`,
          ]
            .filter(Boolean)
            .join("; "),
        readPlaybackSettings,
        async (id, { settings }) => {
          const next = {
            ...settings,
            rate: speed ?? settings.rate,
            preferred: preferred ?? settings.preferred,
          };
          await savePlaybackOptions(next, undefined, id);
          return { speed: next.rate, preferred: next.preferred };
        },
      );
    },
  });
  tools.add({
    group,
    name: "mods_playback_site",
    access: "review",
    schema: z.strictObject({
      pattern: z.string().max(500),
      subdomains: z.boolean(),
      action: z.enum(["speed", "exclude", "allow", "remove"]),
      speed: rate.nullable(),
    }),
    description:
      "Add, replace, or remove a Playback Speed site rule. Supply a hostname or URL prefix and a speed only for speed rules.",
    async run({ pattern, subdomains, action, speed }) {
      const target = normalizePattern(pattern);
      if (!target || (action === "speed" && speed === null))
        return fail("Enter a valid hostname or URL prefix and speed.");
      return checkedChange(
        () =>
          `Playback Speed on ${target}${subdomains ? " and subdomains" : ""}: ${action}${speed === null ? "" : ` at ${speed}×`}.`,
        readPlaybackSettings,
        async (id, { rules }) => {
          const next = rules.filter(
            (rule) => rule.pattern !== target || rule.subdomains !== subdomains,
          );
          if (action !== "remove")
            next.push({
              pattern: target,
              subdomains,
              mode: action,
              ...(action === "speed" && speed !== null ? { rate: speed } : {}),
            });
          if (next.length > 128)
            throw Error(
              "Playback Speed already has the maximum number of rules.",
            );
          await savePlaybackOptions(undefined, next, id);
          return { pattern: target, action };
        },
      );
    },
  });
  tools.add({
    group,
    name: "mods_dark_mode",
    access: "review",
    schema: z.strictObject({ enabled: z.boolean() }),
    description:
      "Enable or disable automatic dark mode. Enabling requires all-sites access already granted.",
    run: ({ enabled }) =>
      checkedChange(
        () => (enabled ? "Enable" : "Disable") + " automatic dark mode.",
        automaticDarkReaderEnabled,
        async (id) => {
          await saveAutomaticDarkSetting(enabled, id);
          return { enabled };
        },
      ),
  });
  tools.add({
    group,
    name: "mods_popup_width",
    access: "review",
    schema: z.strictObject({ width: z.literal([400, 520, 640, 800]) }),
    description: "Set the saved toolbar popup width in pixels.",
    run: ({ width }) =>
      checkedChange<number>(
        (before) => `Toolbar popup width ${before} px → ${width} px.`,
        async (id) => (await readPreferences(id)).popupWidth,
        async (id) => {
          await savePreference("popupWidth", width, id);
          return { width };
        },
      ),
  });
  tools.add({
    group,
    name: "mods_popup_order",
    access: "review",
    schema: z.strictObject({ items: z.array(z.string().max(96)).max(60) }),
    description:
      "Reorder existing popup items. Pass each currently configured item ID exactly once.",
    run: ({ items }) =>
      checkedChange<string[]>(
        (current) => {
          if (
            items.length !== current.length ||
            new Set(items).size !== items.length ||
            !items.every((id) => current.includes(id))
          )
            throw Error("Include each existing item exactly once.");
          return (
            "Reorder toolbar items: " +
            items
              .map((id) =>
                Object.hasOwn(commands, id)
                  ? commands[id as keyof typeof commands].description
                  : id,
              )
              .join(" → ")
          );
        },
        async (id) => (await readPreferences(id)).popupItems,
        async (id) => {
          await savePreference("popupItems", items, id);
          return { items };
        },
      ),
  });
  tools.add({
    group,
    name: "mods_palette_placement",
    access: "review",
    schema: z.strictObject({ placement: z.enum(["centered", "toolbar"]) }),
    description: "Set where the Command palette opens.",
    run: ({ placement }) =>
      checkedChange<string>(
        (current) => `Command palette placement ${current} → ${placement}.`,
        async (id) => (await readPreferences(id)).placement,
        async (id) => {
          await savePreference("placement", placement, id);
          return { placement };
        },
      ),
  });
  tools.add({
    group,
    name: "mods_commands",
    access: "read",
    schema: noArguments,
    description:
      "List every Browser Mods command, its current availability, and the scope needed to run it.",
    async run() {
      const { disabled } = await readPreferences();
      return succeed(
        assistantCommands.map((entry) => ({
          ...entry,
          enabled:
            entry.id === "open-palette" ||
            !disabled.includes(actionSection(entry.id)),
        })),
      );
    },
  });
  tools.add({
    group,
    name: "mods_run_command",
    access: "review",
    schema: z.strictObject({ command: commandId, tab: reference }),
    description:
      "Run an enabled Browser Mods command after approval. Use the command ID supplied by the user or returned by mods_commands. The target web tab must be active in its window. Window and all scope require All tabs, and native commands need the toolbar, shortcut, or feature UI.",
    async run({ command, tab }, { signal }) {
      const access = assistantCommandAccess(command);
      if (!access || !Object.hasOwn(commands, command))
        return fail("Unknown Browser Mods command.");
      if (access === "native")
        return fail(
          "Run this command from the Browser Mods toolbar, palette, or shortcut.",
        );
      if (access !== "tab" && scope.mode !== "all")
        return fail("Switch the assistant to All tabs to use this command.");
      const { description } = commands[command as keyof typeof commands];
      const initial = await scope.resolve(tab, true);
      const address = publicUrl(initial.url);
      if (!initial.active || !initial.url || !address)
        return fail("Focus the target web tab first.");
      const url = initial.url;
      async function check() {
        signal.throwIfAborted();
        const current = await scope.resolve(tab, true);
        if (!current.active)
          throw Error("The approved target is no longer active in its window.");
        if ((await readPreferences()).disabled.includes(actionSection(command)))
          throw Error("This action is disabled in Browser Mods settings.");
        signal.throwIfAborted();
      }
      await check();
      return {
        preview:
          access === "tab"
            ? `${description} on ${new URL(address).hostname}.`
            : access === "window"
              ? `${description} in the window containing ${new URL(address).hostname}.`
              : `${description} across matching regular Chrome windows, starting on ${new URL(address).hostname}.`,
        version: await sha256(
          JSON.stringify([command, initial.id, initial.windowId, url]),
        ),
        check,
        async apply() {
          await check();
          const reply: unknown = await chrome.runtime.sendMessage({
            target: "background",
            type: "assistant-command",
            command,
            tabId: initial.id,
            windowId: initial.windowId,
            url,
            mode: scope.mode,
          });
          if (
            !reply ||
            typeof reply !== "object" ||
            !("ok" in reply) ||
            reply.ok !== true
          )
            throw Error(
              commandErrorMessage(
                reply && typeof reply === "object" && "code" in reply
                  ? reply.code
                  : undefined,
              ),
            );
          return { command, completed: true };
        },
      };
    },
  });
  tools.add({
    group,
    name: "mods_recent_activity",
    access: "read",
    schema: z.strictObject({
      query,
      level: z.enum(["all", "error", "info"]),
      limit: z.number().int().min(1).max(25),
      offset: z.number().int().min(0).max(200),
    }),
    description:
      "Read recent Browser Mods runs and errors from this device. Filter by command ID or label and see a safe error message. Log entries contain no page URL or content.",
    async run({ query, level, limit, offset }) {
      const entries = (await recentActionLog()).flatMap((entry) => {
        const label = Object.hasOwn(commands, entry.action)
          ? commands[entry.action as keyof typeof commands].description
          : entry.action;
        if (
          (level !== "all" && entry.level !== level) ||
          !matches(entry.action + " " + label, query)
        )
          return [];
        return [
          {
            at: new Date(entry.at).toISOString(),
            action: entry.action,
            label,
            outcome: entry.level === "error" ? "failed" : "completed",
            source: entry.source ?? "browser-mods",
            ...(entry.level === "error"
              ? { code: entry.code, message: commandErrorMessage(entry.code) }
              : {}),
          },
        ];
      });
      return succeed({
        total: entries.length,
        entries: entries.slice(offset, offset + limit),
      });
    },
  });
  tools.add({
    group,
    name: "mods_status",
    access: "read",
    schema: noArguments,
    description:
      "Inspect the installed version, active editing profile, permission counts, and feature availability. Check a specific feature with mods_read_settings.",
    async run() {
      const [editing, prefs, grants] = await Promise.all([
        readEditingProfile(),
        readPreferences(),
        chrome.permissions.getAll(),
      ]);
      return succeed({
        version: chrome.runtime.getManifest().version,
        editingProfile: editing
          ? { name: editing.name, shared: editing.shared }
          : null,
        disabledFeatureGroups: prefs.disabled,
        siteGrantCount: grants.origins?.length ?? 0,
        optionalPermissions: grants.permissions,
        settingsPages: settingsPages.length,
        readableSettings: Object.keys(featureSettings),
      });
    },
  });
  tools.add({
    group,
    name: "mods_rdp_status",
    access: "read",
    schema: z.strictObject({ tab: reference }),
    description:
      "Report the RDP helper’s current run phase for the selected browser tab, without any account or portal details.",
    async run({ tab }) {
      const current = await scope.resolve(tab, true);
      const status = await readRdpRun(current.id);
      return succeed({
        phase: status?.phase ?? "idle",
        started: status?.started,
        signInStatus: status?.microsoftStatus,
      });
    },
  });
  tools.add({
    group,
    name: "mods_tab_load_settings",
    access: "review",
    schema: z.strictObject({
      enabled: z.boolean(),
      limit: z.number().int().min(1).max(20),
      pause: z.number().int().min(0).max(120),
    }),
    description:
      "Set tab-load protection, simultaneous load limit, and recent-tab pause window in seconds.",
    run: (next) =>
      checkedChange(
        (before) =>
          `Tab-load protection ${before.enabled ? "on" : "off"} → ${next.enabled ? "on" : "off"}, limit ${before.limit} → ${next.limit}, pause ${before.pause} → ${next.pause} seconds.`,
        getLoadSettings,
        async (target) => {
          await saveLoadSettings(next, target);
          return next;
        },
      ),
  });
  tools.add({
    group,
    name: "mods_tab_switching",
    access: "review",
    schema: z.strictObject({
      includeOtherWindows: z.boolean().nullable(),
      resetAfterPause: z.boolean().nullable(),
    }),
    description:
      "Change or preserve tab switching across windows and whether a pause resets recent-tab traversal. Use null to preserve each value.",
    async run(args) {
      const client = createTabSettings(chrome.storage);
      return checkedChange(
        (before) =>
          `Recent tabs across windows ${before.includeOtherWindows} → ${args.includeOtherWindows ?? before.includeOtherWindows}; reset after pause ${before.resetAfterPause} → ${args.resetAfterPause ?? before.resetAfterPause}.`,
        client.readTabSettings,
        async (target) => {
          const patch = {
            ...(args.includeOtherWindows !== null
              ? { includeOtherWindows: args.includeOtherWindows }
              : {}),
            ...(args.resetAfterPause !== null
              ? { resetAfterPause: args.resetAfterPause }
              : {}),
          };
          await client.saveTabSettings(patch, target);
          return patch;
        },
      );
    },
  });
  tools.add({
    group,
    name: "mods_set_common_setting",
    access: "review",
    schema: z.strictObject({
      change: z.discriminatedUnion("setting", [
        z.strictObject({
          setting: z.literal("fullPageMode"),
          value: z.enum(captureModes),
        }),
        z.strictObject({
          setting: z.literal("fullPageOutput"),
          value: z.enum(captureOutputs),
        }),
        z.strictObject({
          setting: z.literal("chatgptCopyClipboard"),
          value: z.boolean(),
        }),
        z.strictObject({
          setting: z.literal("bookmarkSearchUrls"),
          value: z.boolean(),
        }),
        z.strictObject({
          setting: z.literal("searchMode"),
          value: z.enum(["scoped", "everything", "commands"]),
        }),
        z.strictObject({
          setting: z.literal("includeDisabled"),
          value: z.boolean(),
        }),
      ]),
    }),
    description:
      "Change a Browser Mods preference for screen capture, bookmark search, or command palette search. This tool accepts the listed preference IDs only.",
    run: ({ change: { setting, value } }) =>
      checkedChange<string | boolean | string[]>(
        (before) => `${setting} ${String(before)} → ${value}.`,
        async (target) => (await readPreferences(target))[setting],
        async (target) => {
          await savePreference(setting, value, target);
          return { setting, value };
        },
      ),
  });
}
