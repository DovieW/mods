import { revealPage, startedKnownTheme } from "./first-paint";
import { repairKey } from "../domain/repairs";
import { siteStyle } from "../domain/sites";
import type { Theme } from "../domain/theme";
import { inspectPageBrightness } from "../../../platform/chrome/page-brightness";
import { pageNotice } from "../../../ui/page-notice";
import {
  autoDarkExcludedKey,
  forcedKey,
  pagePolicy,
  appearanceKey,
  autoDarkKey,
  autoDarkPermissionKey,
  readExcludedSites,
} from "./automatic-settings";

export async function applyDarkTheme(
  renderTheme: (theme: Theme, signal: AbortSignal, css: string) => () => void,
) {
  if (chrome.extension.inIncognitoContext) return;
  const token = Symbol.for("mods.autoDark.active");
  if (Reflect.has(globalThis, token)) return;
  const early = startedKnownTheme();
  let initial = early
    ? "unknown"
    : inspectPageBrightness(Boolean(siteStyle(location.hostname)));
  if (initial === "filtered") return;
  Reflect.set(globalThis, token, true);
  let removeNotice: (() => void) | undefined;
  const lifecycle = new AbortController();
  let clear: (() => void) | undefined;
  function render(t: Theme, css: string) {
    clear?.();
    clear = renderTheme(t, lifecycle.signal, css);
  }
  const stop = () => {
    if (lifecycle.signal.aborted) return;
    lifecycle.abort();
    Reflect.deleteProperty(globalThis, token);
    chrome.storage.onChanged.removeListener(settingsChanged);
    removeNotice?.();
    clear?.();
  };
  function settingsChanged(
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) {
    if (area !== "local") return;
    if (
      readExcludedSites(changes[autoDarkExcludedKey]?.newValue).includes(
        location.hostname,
      )
    )
      stop();
    else if (
      changes[repairKey] ||
      changes[appearanceKey] ||
      changes[forcedKey] ||
      changes[autoDarkKey] ||
      changes[autoDarkPermissionKey]
    )
      void chrome.runtime
        .sendMessage({ type: "mods.auto-dark.allowed" })
        .then((allowed: unknown) => {
          if (allowed !== true) stop();
          else if (changes[repairKey] || changes[appearanceKey])
            void pagePolicy(location.hostname)
              .then((policy) => {
                if (lifecycle.signal.aborted) return;
                if (
                  !policy.allowed ||
                  (!policy.force && initial !== "bright")
                ) {
                  stop();
                  return;
                }
                if (!policy.notice) removeNotice?.();
                render(policy.theme, policy.css);
              })
              .catch(stop);
        }, stop);
  }
  chrome.storage.onChanged.addListener(settingsChanged);
  try {
    const allowed: unknown = await chrome.runtime.sendMessage({
      type: "mods.auto-dark.allowed",
    });
    lifecycle.signal.throwIfAborted();
    const policy = await pagePolicy(location.hostname);
    lifecycle.signal.throwIfAborted();
    if (early) {
      if (document.readyState === "loading")
        await new Promise<void>((resolve) => {
          document.addEventListener(
            "DOMContentLoaded",
            () => {
              resolve();
            },
            {
              once: true,
            },
          );
        });
      lifecycle.signal.throwIfAborted();
      // Sample the site's own colors and render in the same task, without a
      // light frame in between. A new native dark theme takes precedence.
      revealPage();
    }
    const light = inspectPageBrightness(Boolean(siteStyle(location.hostname)));
    if (early) initial = light;
    if (
      allowed !== true ||
      light === "filtered" ||
      !policy.allowed ||
      (!policy.force && light !== "bright")
    ) {
      Reflect.deleteProperty(globalThis, token);
      chrome.storage.onChanged.removeListener(settingsChanged);
      return;
    }
    render(policy.theme, policy.css);
    revealPage();
    const show: unknown = await chrome.runtime.sendMessage({
      type: "mods.auto-dark.notice",
    });
    lifecycle.signal.throwIfAborted();
    if (show === true)
      removeNotice = pageNotice(
        "dark",
        "Dark mode applied",
        "Browser Mods darkened this bright page.",
        [
          {
            label: "Exclude this site",
            run: async () => {
              const result: unknown = await chrome.runtime.sendMessage({
                type: "mods.auto-dark.exclude",
              });
              if (result !== true)
                throw Error("Couldn’t save the site exclusion.");
              stop();
            },
          },
        ],
        () => removeNotice?.(),
      );
  } catch {
    stop();
  } finally {
    revealPage();
  }
}
