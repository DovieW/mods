import { preferences, resolveTheme, pattern } from "../domain/theme";
import { readSettings } from "../../../platform/storage/settings-profiles";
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
export const toggleSiteDark: CommandHandler = async (
  { active, window },
  _granted,
  source,
) => {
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
    !(await chrome.permissions.contains(grant)) &&
    !(await chrome.permissions.request(grant).catch(() => false))
  )
    throw commandError("dark_site_access");
  const run = pending.then(async () => {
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
    const documentTarget = { ...target, documentIds: [check.documentId] };
    const off = check.result;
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
    const exclude = (await automaticDarkExclusions()).filter((s) => s !== site);
    const force = (await forcedSites()).filter((s) => s !== site);
    (off ? exclude : force).push(site);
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
    await writeSettings("local", {
      [autoDarkExcludedKey]: exclude,
      [forcedKey]: force,
    });
    if (!off)
      await chrome.scripting.executeScript({
        target: documentTarget,
        files: [darkScript(site)],
      });
  });
  pending = run.catch(() => {});
  await run;
};
const learnedKey = "mods.autoDark.learned";
const notifiedKey = "mods.autoDark.notified";

const historyLimit = 10_000;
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
function historySites(value: unknown): Set<string> {
  const sites = new Set<string>();
  if (Array.isArray(value))
    for (const host of value.slice(-historyLimit) as unknown[])
      if (
        typeof host === "string" &&
        !host.includes("*") &&
        pattern(host) === host
      )
        sites.add(host);
  return sites;
}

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
    if (type === "mods.auto-dark.include") {
      if (
        !isDarkReaderOptions(sender) ||
        !("site" in request) ||
        typeof request.site !== "string"
      )
        return;
      const site = request.site;
      const update = pending.then(async () => {
        const edit = editorProfile(sender.url);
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
      const remember = policy.theme.mode === 1 && !learned.has(hostname);
      const show = policy.notice && !notified.has(hostname);
      // Refresh recency in memory. Persist the order on the next insertion,
      // avoiding a storage write and registration update on every page.
      if (policy.theme.mode === 1) rememberSite(learned, hostname);
      if (policy.notice) rememberSite(notified, hostname);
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

export async function registerDarkStart() {
  const id = "browser-mods-dark-start";
  const [settings, saved, permissions, [existing]] = await Promise.all([
    readSettings("local", [
      autoDarkKey,
      appearanceKey,
      forcedKey,
      autoDarkExcludedKey,
    ]),
    chrome.storage.local.get([learnedKey, notifiedKey]),
    chrome.permissions.getAll(),
    chrome.scripting.getRegisteredContentScripts({ ids: [id] }),
  ]);
  const automatic = settings[autoDarkKey] === true;
  const forced = new Set(readExcludedSites(settings[forcedKey]));
  const excluded = new Set(readExcludedSites(settings[autoDarkExcludedKey]));
  const prefs = preferences(settings[appearanceKey]);
  const sites = new Set(forced);
  if (automatic) {
    for (const site of historySites(saved[learnedKey] ?? saved[notifiedKey]))
      sites.add(site);
    for (const rule of prefs.rules)
      if (rule.action === "always") sites.add(rule.site.replace(/^\*\./, ""));
  }
  const allowed = [...sites].filter((site) => {
    if (!pattern(site)) return false;
    const policy = resolveTheme(
      prefs,
      site,
      automatic,
      forced.has(site),
      excluded.has(site),
    );
    return policy.allowed && policy.theme.mode === 1;
  });
  const matches = grantedMatches(allowed, permissions.origins ?? []).sort();
  const script = {
    id,
    matches,
    js: ["dark-start.js"],
    runAt: "document_start" as const,
  };
  if (!matches.length) {
    if (existing)
      await chrome.scripting.unregisterContentScripts({ ids: [id] });
  } else if (!existing) await chrome.scripting.registerContentScripts([script]);
  else if (JSON.stringify(existing.matches) !== JSON.stringify(matches))
    await chrome.scripting.updateContentScripts([script]);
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
