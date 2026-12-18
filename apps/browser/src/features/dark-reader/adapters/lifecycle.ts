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
  const tailored = Boolean(siteStyle(location.hostname));
  let initial = early ? "unknown" : inspectPageBrightness(tailored);
  if (initial === "filtered") return;
  Reflect.set(globalThis, token, true);
  let removeNotice: (() => void) | undefined;
  const lifecycle = new AbortController();
  let clear: (() => void) | undefined;
  let revision = 0;
  async function render(t: Theme, css: string) {
    const current = ++revision;
    removeNotice?.();
    clear?.();
    clear = undefined;
    const locked =
      !tailored &&
      t.engine === "dynamicTheme" &&
      document.querySelector('meta[name="darkreader-lock"]');
    if (!locked) clear = renderTheme(t, lifecycle.signal, css);
    revealPage();
    if (t.mode !== 1) {
      if (locked) stop();
      return false;
    }
    // Dark Reader may return before its styles settle, or leave an opaque
    // application surface white. Its own marker is not proof of a dark page.
    if (!locked)
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 300);
      });
    if (current !== revision || lifecycle.signal.aborted) return false;
    const inverted = () =>
      getComputedStyle(document.documentElement).filter.includes("invert(1)");
    if (!tailored && t.engine === "cssFilter") {
      const applied = inverted();
      if (!applied) stop();
      return applied && initial === "bright";
    }
    const result = inspectPageBrightness(tailored, true);
    if (result === "dark" && !locked) return true;
    if (!tailored && result === "bright" && initial === "bright") {
      // Remove the dynamic engine first. Never invert an already dark page
      // or stack a filter over another extension.
      clear?.();
      clear = undefined;
      if (inspectPageBrightness() === "bright") {
        clear = renderTheme(
          { ...t, engine: "cssFilter" },
          lifecycle.signal,
          css,
        );
        if (inverted()) return true;
      }
      stop();
    } else if (locked || result === "bright") stop();
    return false;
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
                return render(policy.theme, policy.css);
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
    const light = inspectPageBrightness(tailored);
    if (
      early &&
      allowed === true &&
      policy.allowed &&
      !policy.force &&
      (light === "dark" || light === "unknown")
    ) {
      // Release the toggle while a known site replaces its startup screen.
      // The worker checks permissions and rules again before injection.
      stop();
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 750);
      });
      if (
        !Reflect.has(globalThis, token) &&
        inspectPageBrightness(tailored) === "bright"
      )
        await chrome.runtime.sendMessage({ type: "mods.auto-dark.apply" });
      return;
    }
    initial = light;
    if (
      allowed !== true ||
      light === "filtered" ||
      !policy.allowed ||
      (!policy.force && light !== "bright")
    ) {
      stop();
      return;
    }
    if (!(await render(policy.theme, policy.css))) return;
    const verified = revision;
    const show: unknown = await chrome.runtime.sendMessage({
      type: "mods.auto-dark.notice",
    });
    lifecycle.signal.throwIfAborted();
    if (show === true && verified === revision)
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
