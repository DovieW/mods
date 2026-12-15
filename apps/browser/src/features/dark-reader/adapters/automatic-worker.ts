import { darkScript } from "../domain/sites";
import {
  editorProfile,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import {
  pagePolicy,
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
const notifiedKey = "mods.autoDark.notified";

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

    async function allowed() {
      return (
        (await pagePolicy(hostname)).allowed &&
        (await chrome.permissions.contains(grant))
      );
    }

    async function act() {
      if (!(await allowed())) return false;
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
      const notified = readExcludedSites(
        (await chrome.storage.local.get(notifiedKey))[notifiedKey],
      );
      if (notified.includes(hostname)) return false;
      await chrome.storage.local.set({
        [notifiedKey]: [site, ...notified].slice(0, 512),
      });
      return true;
    }
    // Only writes to the notice and exclusion lists need serialization.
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
  const origins = (await chrome.permissions.getAll()).origins ?? [];
  return origins.flatMap((origin) =>
    origin === "<all_urls>"
      ? ["http://*/*", "https://*/*"]
      : /^(?:https?|\*):\/\//.test(origin)
        ? [origin]
        : [],
  );
}

export function automaticDarkSettingChanged(
  changes: Record<string, chrome.storage.StorageChange>,
) {
  return autoDarkKey in changes || forcedKey in changes;
}
