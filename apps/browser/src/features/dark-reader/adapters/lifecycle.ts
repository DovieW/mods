import { exposeSiteColors, revealPage, startedKnownTheme } from "./first-paint";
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

// A blocking script or deferred module can hold DOMContentLoaded long after
// the app is visible. Watch only the parser's creation of the document body.
async function waitForBody(signal: AbortSignal) {
  if (document.querySelector("body") || document.readyState !== "loading")
    return;
  await new Promise<void>((resolve) => {
    const observer = new MutationObserver(() => {
      if (document.querySelector("body")) done();
    });
    function done() {
      observer.disconnect();
      clearTimeout(timeout);
      signal.removeEventListener("abort", done);
      resolve();
    }
    const timeout = setTimeout(done, 2000);
    signal.addEventListener("abort", done, { once: true });
    observer.observe(document, { childList: true, subtree: true });
  });
}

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
    if (t.mode !== 1) {
      revealPage();
      if (locked) stop();
      return false;
    }
    // Dark Reader may return before its styles settle, or leave an opaque
    // application surface white. Its own marker is not proof of a dark page.
    if (
      !locked &&
      (t.engine === "cssFilter" ||
        inspectPageBrightness(tailored, true) === "dark")
    ) {
      revealPage();
    }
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
    if (result === "dark" && !locked) {
      revealPage();
      return true;
    }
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
        if (inverted()) {
          revealPage();
          return true;
        }
      }
      stop();
    } else if (locked || result === "bright") stop();
    return false;
  }
  const stop = () => {
    if (lifecycle.signal.aborted) return;
    lifecycle.abort();
    revealPage();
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
    const [allowed, policy] = await Promise.all([
      chrome.runtime.sendMessage<unknown, unknown>({
        type: "mods.auto-dark.allowed",
      }),
      pagePolicy(location.hostname),
      early ? waitForBody(lifecycle.signal) : undefined,
    ]);
    lifecycle.signal.throwIfAborted();
    if (early) exposeSiteColors();
    let light = inspectPageBrightness(tailored);
    if (
      early &&
      allowed === true &&
      policy.allowed &&
      !policy.force &&
      (light === "dark" || light === "unknown")
    ) {
      // A known site may now have its own dark theme or a temporary spinner.
      // Keep the cover through the loading shell and recheck once.
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 750);
      });
      lifecycle.signal.throwIfAborted();
      light = inspectPageBrightness(tailored);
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
