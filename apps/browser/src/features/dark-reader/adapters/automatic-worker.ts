import { readNoticeTime } from "../../../platform/storage/overlay-times";
import {
  historySites,
  unruledSites,
  historyLimit,
  learnedKey,
  notifiedKey,
} from "../domain/learned";
import { preferences, pattern, resolveTheme } from "../domain/theme";
import {
  readSettings,
  readEditingProfile,
} from "../../../platform/storage/settings-profiles";
import { darkScript } from "../domain/sites";
import {
  editorProfile,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import {
  pagePolicy,
  appearanceKey,
  forcedKey,
  forcedSites,
  autoDarkKey,
  autoDarkExcludedKey,
  autoDarkPermissionKey,
  automaticDarkExclusions,
  automaticDarkReaderEnabled,
  automaticDarkSite,
  isDarkReaderOptions,
  readExcludedSites,
} from "./automatic-settings";

import { commandError } from "../../../core/actions/errors";
import type { CommandHandler } from "../../../contracts/browser";
import { inspectPageBrightness } from "../../../platform/chrome/page-brightness";

let pending: Promise<unknown> = Promise.resolve();
export function setSiteDark(
  mode: "toggle" | "dark-always" | "dark-never" | "dark-auto",
): CommandHandler {
  return async ({ active, window }, _granted, source) => {
    if (
      !active ||
      active.incognito ||
      active.pendingUrl ||
      source?.id !== active.id ||
      source.url !== active.url ||
      source.windowId !== window.id
    )
      throw commandError("invalid_target");
    const site = automaticDarkSite(active.url);
    if (!site || site.includes("*")) throw commandError("invalid_target");
    const origin = new URL(active.url);
    const grant = { origins: [origin.protocol + "//" + site + "/*"] };
    if (
      (mode === "dark-always" || mode === "toggle") &&
      !(await chrome.permissions.contains(grant)) &&
      !(await chrome.permissions.request(grant).catch(() => false))
    )
      throw commandError("dark_site_access");
    const run = pending.then(async () => {
      let off = true;
      let documentTarget: chrome.scripting.InjectionTarget | undefined;
      if (mode === "dark-always" || mode === "toggle") {
        const target = { tabId: active.id };
        const [check] = await chrome.scripting.executeScript({
          target,
          func: (url: string) =>
            location.href === url
              ? Reflect.has(globalThis, Symbol.for("mods.autoDark.active"))
              : null,
          args: [active.url],
        });
        if (!check?.documentId || typeof check.result !== "boolean")
          throw commandError("invalid_target");
        documentTarget = { ...target, documentIds: [check.documentId] };
        off = mode === "toggle" && check.result;
        if (
          !off &&
          (
            await chrome.scripting.executeScript({
              target: documentTarget,
              func: inspectPageBrightness,
            })
          )[0]?.result === "filtered"
        )
          throw commandError("dark_reader_brightness");
      }
      const edit = (await readEditingProfile())?.id;
      const exclude = (await automaticDarkExclusions(edit)).filter(
        (s) => s !== site,
      );
      const force = (await forcedSites(edit)).filter((s) => s !== site);
      if (mode !== "dark-auto") (off ? exclude : force).push(site);
      if (exclude.length > 512 || force.length > 512)
        throw commandError("dark_site_limit");
      const tab = await chrome.tabs.get(active.id);
      if (
        !tab.active ||
        tab.windowId !== window.id ||
        tab.pendingUrl ||
        tab.url !== active.url
      )
        throw commandError("invalid_target");
      await writeSettings(
        "local",
        {
          [autoDarkExcludedKey]: exclude,
          [forcedKey]: force,
        },
        edit,
      );
      if (!off && documentTarget)
        await chrome.scripting.executeScript({
          target: documentTarget,
          files: [darkScript(site)],
        });
    });
    pending = run.catch(() => {});
    await run;
  };
}
export const toggleSiteDark = setSiteDark("toggle");
let history: { learned: Set<string>; notified: Set<string> } | undefined;
function rememberSite(sites: Set<string>, host: string) {
  sites.delete(host);
  sites.add(host);
  if (sites.size > historyLimit) {
    const oldest = sites.values().next().value;
    if (oldest !== undefined) sites.delete(oldest);
  }
}

// History is device-local, separate from the profile's editable rule lists.
// Keep one entry per hostname. Repeated visits require no storage write.
export function registerAutomaticDarkReader() {
  chrome.permissions.onRemoved.addListener(({ origins }) => {
    if (origins?.length)
      void automaticDarkReaderEnabled()
        .then(async (enabled) => {
          if (enabled || (await forcedSites()).length)
            await chrome.storage.local.set({
              [autoDarkPermissionKey]: crypto.randomUUID(),
            });
        })
        .catch(() => {});
  });
  chrome.runtime.onMessage.addListener((request: unknown, sender, respond) => {
    if (
      sender.id !== chrome.runtime.id ||
      sender.frameId !== 0 ||
      sender.tab?.incognito ||
      !request ||
      typeof request !== "object" ||
      !("type" in request)
    )
      return;
    const type = request.type;
    if (type === "mods.auto-dark.include" || type === "mods.auto-dark.manage") {
      if (
        !isDarkReaderOptions(sender) ||
        !("site" in request) ||
        typeof request.site !== "string"
      )
        return;
      const site = request.site;
      const update = pending.then(async () => {
        const edit = editorProfile(sender.url);
        if (type === "mods.auto-dark.manage") {
          if (!("action" in request) || !pattern(site) || site.includes("*"))
            return false;
          const saved = await chrome.storage.local.get([
            learnedKey,
            notifiedKey,
          ]);
          const entries = historySites(saved[learnedKey] ?? saved[notifiedKey]);
          if (!entries.delete(site)) return false;
          if (request.action === "always" || request.action === "never") {
            const always = (await forcedSites(edit)).filter((h) => h !== site);
            const never = (await automaticDarkExclusions(edit)).filter(
              (h) => h !== site,
            );
            (request.action === "always" ? always : never).push(site);
            if (always.length > 512 || never.length > 512) return false;
            await writeSettings(
              "local",
              { [forcedKey]: always, [autoDarkExcludedKey]: never },
              edit,
            );
          } else if (request.action !== "forget") return false;
          await chrome.storage.local.set({ [learnedKey]: [...entries] });
          return true;
        }
        const sites = await automaticDarkExclusions(edit);
        const forced = await forcedSites(edit);
        await writeSettings(
          "local",
          {
            [forcedKey]: forced.filter((entry) => entry !== site),
            [autoDarkExcludedKey]: sites.filter((entry) => entry !== site),
          },
          edit,
        );
        return true;
      });
      pending = update.catch(() => {});
      void update.then(respond, () => {
        respond(false);
      });
      return true;
    }
    if (
      type !== "mods.auto-dark.apply" &&
      type !== "mods.auto-dark.notice" &&
      type !== "mods.auto-dark.exclude" &&
      type !== "mods.auto-dark.allowed"
    )
      return;
    const address = URL.parse(sender.url ?? "");
    const site = automaticDarkSite(sender.url ?? "");
    const id = sender.tab?.id;
    const documentId = sender.documentId;
    if (!address || !site || id === undefined || !documentId) return;
    const hostname = site;
    const target = { tabId: id, documentIds: [documentId] };
    const grant = { origins: [`${address.protocol}//${site}/*`] };

    async function act() {
      const policy = await pagePolicy(hostname);
      if (!policy.allowed || !(await chrome.permissions.contains(grant)))
        return false;
      if (type === "mods.auto-dark.allowed") return true;
      if (type === "mods.auto-dark.apply") {
        await chrome.scripting.executeScript({
          target,
          injectImmediately: true,
          files: [darkScript(hostname)],
        });
        return true;
      }
      if (type === "mods.auto-dark.exclude") {
        const exclusions = await automaticDarkExclusions();
        if (exclusions.length >= 512) return false;
        await writeSettings("local", {
          [autoDarkExcludedKey]: [...exclusions, site],
          [forcedKey]: (await forcedSites()).filter((entry) => entry !== site),
        });
        return true;
      }
      if (!history) {
        const saved = await chrome.storage.local.get([learnedKey, notifiedKey]);
        history = {
          notified: historySites(saved[notifiedKey]),
          learned: historySites(saved[learnedKey] ?? saved[notifiedKey]),
        };
      }
      const { notified, learned } = history;
      const remember = policy.learn && !learned.has(hostname);
      const show =
        policy.notice &&
        !notified.has(hostname) &&
        (await readNoticeTime("dark")) > 0;
      // Refresh recency in memory. Persist the order on the next insertion,
      // avoiding a storage write and registration update on every page.
      if (policy.learn) rememberSite(learned, hostname);
      if (show) rememberSite(notified, hostname);
      if (remember || show) {
        try {
          await chrome.storage.local.set({
            ...(remember ? { [learnedKey]: [...learned] } : {}),
            ...(show ? { [notifiedKey]: [...notified] } : {}),
          });
        } catch {
          history = undefined;
          return false;
        }
      }
      return show;
    }
    // Serialize history and exclusion writes from concurrent tabs.
    const update =
      type === "mods.auto-dark.notice" || type === "mods.auto-dark.exclude"
        ? pending.then(act)
        : act();
    if (type === "mods.auto-dark.notice" || type === "mods.auto-dark.exclude")
      pending = update.catch(() => {});
    void update.then(respond, () => {
      respond(false);
    });
    return true;
  });
}

export async function automaticDarkMatches() {
  if (!(await automaticDarkReaderEnabled())) {
    const sites = await forcedSites();
    if (!sites.length) return [];
    const grants = (await chrome.permissions.getAll()).origins ?? [];
    return grantedMatches(sites, grants);
  }
  const origins = (await chrome.permissions.getAll()).origins ?? [];
  return origins.flatMap((origin) =>
    origin === "<all_urls>"
      ? ["http://*/*", "https://*/*"]
      : /^(?:https?|\*):\/\//.test(origin)
        ? [origin]
        : [],
  );
}

function grantedMatches(sites: string[], grants: string[]) {
  return sites.flatMap((site) =>
    ["http", "https"].flatMap((protocol) => {
      const matches = grants.some((grant) => {
        if (grant === "<all_urls>") return true;
        const [scheme, host] = grant.split("://");
        if (scheme !== protocol && scheme !== "*") return false;
        const pattern = host?.split("/")[0];
        return (
          pattern === "*" ||
          pattern === site ||
          (pattern?.startsWith("*.") &&
            (site === pattern.slice(2) || site.endsWith(pattern.slice(1))))
        );
      });
      return matches ? [protocol + "://" + site + "/*"] : [];
    }),
  );
}

// Let Chrome choose the document-start path synchronously, before any
// storage call. An explicit site decision must never get the discovery cover.
export async function registerDarkStart(origins: string[], native: string[]) {
  const first = "browser-mods-dark-start",
    known = "browser-mods-dark-known";
  const [settings, saved, registered] = await Promise.all([
    readSettings("local", [
      autoDarkKey,
      appearanceKey,
      forcedKey,
      autoDarkExcludedKey,
    ]),
    chrome.storage.local.get([learnedKey, notifiedKey]),
    chrome.scripting.getRegisteredContentScripts({ ids: [first, known] }),
  ]);
  const prefs = preferences(settings[appearanceKey]);
  const enabled =
    settings[autoDarkKey] === true &&
    !prefs.listedOnly &&
    prefs.theme.mode === 1;
  const forced = readExcludedSites(settings[forcedKey]);
  const excluded = readExcludedSites(settings[autoDarkExcludedKey]);
  const choices = [...forced, ...excluded];
  const explicit = [
    ...native,
    ...choices.map((h) => "*://" + h + "/*"),
    ...prefs.rules.map((r) => "*://*." + r.site.replace(/^\*\./, "") + "/*"),
  ];
  const learned =
    enabled && prefs.learn
      ? unruledSites(
          [...historySites(saved[learnedKey] ?? saved[notifiedKey])],
          choices,
          prefs.rules,
        )
      : [];
  // Promoting a learned hostname to Always keeps the early theme, without
  // putting a discovery cover on any manually configured site.
  const candidates = new Set([
    ...forced,
    ...prefs.rules
      .filter((rule) => rule.action === "always")
      .map((rule) => rule.site.replace(/^\*\./, "")),
  ]);
  const always = [...candidates].filter((host) => {
    const policy = resolveTheme(
      prefs,
      host,
      settings[autoDarkKey] === true,
      forced.includes(host),
      excluded.includes(host),
    );
    return policy.allowed && policy.force && policy.theme.mode === 1;
  });
  const early = grantedMatches([...learned, ...always], origins);
  async function sync(
    id: string,
    file: string,
    matches: string[],
    skip: string[],
  ) {
    const previous = registered.find((entry) => entry.id === id);
    if (!matches.length) {
      if (previous)
        await chrome.scripting.unregisterContentScripts({ ids: [id] });
      return;
    }
    const script = {
      id,
      js: [file],
      runAt: "document_start" as const,
      matches: matches.sort(),
      excludeMatches: [...new Set(skip)].sort(),
    };
    if (!previous) await chrome.scripting.registerContentScripts([script]);
    else if (
      JSON.stringify(previous.matches) !== JSON.stringify(script.matches) ||
      JSON.stringify(previous.excludeMatches ?? []) !==
        JSON.stringify(script.excludeMatches)
    )
      await chrome.scripting.updateContentScripts([script]);
  }
  await sync(known, "dark-known.js", early, native);
  await sync(
    first,
    "dark-start.js",
    enabled && prefs.protectNew ? origins : [],
    [...explicit, ...learned.map((h) => "*://" + h + "/*")],
  );
}

export function automaticDarkSettingChanged(
  changes: Record<string, chrome.storage.StorageChange>,
) {
  if (learnedKey in changes || notifiedKey in changes) history = undefined;
  return [
    autoDarkKey,
    forcedKey,
    autoDarkExcludedKey,
    appearanceKey,
    learnedKey,
  ].some((key) => key in changes);
}
