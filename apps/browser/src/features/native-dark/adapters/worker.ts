import {
  editorProfile,
  writeSettings,
  writeProfileTarget,
} from "../../../platform/storage/settings-profiles";
import { commandError } from "../../../core/actions/errors";
import { optionalContextMenu } from "../../../platform/chrome/optional-context-menu";
import { registerOptionalPageLifecycle } from "../../../platform/chrome/optional-page-lifecycle";
import { isOptionsSender } from "../../../platform/chrome/options-sender";
import { inspectPageBrightness } from "../../../platform/chrome/page-brightness";
import {
  darkControl,
  maxNativeDarkRules,
  nativeThemeGrant,
  nativeThemeKey,
  nativeThemeOrigin,
} from "../domain/rules";
import { readNativeThemeRules } from "./storage";
import { chooseDarkControl } from "./control";
import { assistedThemeControl } from "./assistant";
import { AiHelperError } from "../../../platform/chrome/ai-helper";
import {
  automaticDarkMatches,
  registerDarkStart,
  automaticDarkSettingChanged,
} from "../../dark-reader/public";

const scriptId = "browser-mods-native-dark";
const file = "native-dark.js";

export const nativeDarkMenu = optionalContextMenu("mods.nativeDarkMenu.v1", {
  id: "mods-native-dark",
  title: "Use this site’s dark theme",
  contexts: ["page"],
  documentUrlPatterns: ["http://*/*", "https://*/*"],
});
export const assistDarkMenu = optionalContextMenu(
  "mods.darkAssistMenu.v1",
  {
    id: "mods-discover-dark-theme",
    title: "Find dark mode with AI",
    contexts: ["page"],
    documentUrlPatterns: ["http://*/*", "https://*/*"],
  },
  ["nativeMessaging"],
);

export function registerNativeDark(
  report: (action: string, error: unknown) => Promise<void>,
) {
  async function reconcile() {
    const [rules, automatic] = await Promise.all([
      readNativeThemeRules(),
      automaticDarkMatches(),
    ]);
    const matches = [
      ...new Set([
        ...automatic,
        ...rules
          .filter(({ enabled, granted }) => enabled && granted)
          .flatMap(({ origin }) => nativeThemeGrant(origin).origins),
      ]),
    ].sort();
    const [existing] = await chrome.scripting.getRegisteredContentScripts({
      ids: [scriptId],
    });
    if (!matches.length && existing)
      await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
    else if (matches.length && !existing)
      await chrome.scripting.registerContentScripts([
        { id: scriptId, matches, js: [file], runAt: "document_end" },
      ]);
    else if (
      existing &&
      (existing.runAt !== "document_end" ||
        JSON.stringify(existing.matches) !== JSON.stringify(matches))
    )
      await chrome.scripting.updateContentScripts([
        { id: scriptId, matches, js: [file], runAt: "document_end" },
      ]);
    await registerDarkStart(
      automatic,
      rules
        .filter(({ enabled, granted }) => enabled && granted)
        .flatMap(({ origin }) => nativeThemeGrant(origin).origins),
    );
  }

  const queue = registerOptionalPageLifecycle({
    reconcile,
    onError: () => {
      console.error("Browser Mods: Couldn’t update native dark theme access.");
    },
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (
      area === "local" &&
      (nativeThemeKey in changes || automaticDarkSettingChanged(changes))
    )
      void queue(reconcile).catch(() => {});
  });

  const active = new Set<number>();
  async function useTheme(
    { pageUrl }: chrome.contextMenus.OnClickData,
    source: chrome.tabs.Tab | undefined,
    assisted: boolean,
  ) {
    const id = source?.id;
    const origin = nativeThemeOrigin(pageUrl ?? "");
    if (
      id === undefined ||
      !origin ||
      !source?.active ||
      source.pendingUrl ||
      source.incognito ||
      source.url !== pageUrl ||
      active.has(id)
    )
      return;

    active.add(id);
    try {
      const live = await chrome.tabs.get(id);
      if (
        !live.active ||
        live.windowId !== source.windowId ||
        live.url !== pageUrl ||
        live.pendingUrl
      )
        throw commandError("invalid_target");

      const [before] = await chrome.scripting.executeScript({
        target: { tabId: id },
        func: inspectPageBrightness,
      });
      if (before?.result !== "bright")
        throw commandError("dark_reader_brightness");
      const target = { tabId: id, documentIds: [before.documentId] };
      const [choice] = await chrome.scripting.executeScript({
        target,
        func: chooseDarkControl,
        args: [],
      });
      const control = darkControl.safeParse(
        choice?.result ??
          (assisted
            ? await assistedThemeControl(target, live.url ?? "")
            : undefined),
      );
      if (!control.success) throw commandError("native_dark_control");

      // The site's own listener can apply an asynchronous theme transition.
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 750);
      });
      const [after] = await chrome.scripting.executeScript({
        target,
        func: inspectPageBrightness,
      });
      if (after?.result !== "dark") throw commandError("native_dark_verify");
      await queue(async () => {
        const target = await writeProfileTarget();
        const rules = await readNativeThemeRules(target);
        const existing = rules.find((entry) => entry.origin === origin);
        const others = rules.filter((entry) => entry.origin !== origin);
        if (others.length >= maxNativeDarkRules)
          throw commandError("native_dark_limit");
        await writeSettings(
          "local",
          {
            [nativeThemeKey]: [
              {
                origin,
                control: control.data,
                enabled: existing?.enabled ?? false,
              },
              ...others,
            ].map(({ origin, control, enabled }) => ({
              origin,
              control,
              enabled,
            })),
          },
          target,
        );
      });
    } catch (failure) {
      await report(
        "native-dark-mode",
        failure instanceof AiHelperError
          ? commandError("native_dark_ai_helper")
          : failure,
      );
    } finally {
      active.delete(id);
    }
  }
  nativeDarkMenu.register((info, tab) => useTheme(info, tab, false));
  assistDarkMenu.register((info, tab) => useTheme(info, tab, true));

  chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (
      !isOptionsSender(sender) ||
      !sender.tab ||
      sender.tab.incognito ||
      !message ||
      typeof message !== "object" ||
      !("type" in message) ||
      message.type !== "mods.nativeDark.rule" ||
      !("origin" in message) ||
      typeof message.origin !== "string" ||
      nativeThemeOrigin(message.origin) !== message.origin ||
      !("action" in message) ||
      (message.action !== "enable" &&
        message.action !== "disable" &&
        message.action !== "remove")
    )
      return;
    const { origin, action } = message;
    void queue(async () => {
      const edit = editorProfile(sender.url);
      const current = await readNativeThemeRules(edit);
      if (
        action === "enable" &&
        !(await chrome.permissions.contains(nativeThemeGrant(origin)))
      )
        throw Error("Site access isn’t available.");
      await writeSettings(
        "local",
        {
          [nativeThemeKey]: current.flatMap((entry) => {
            if (entry.origin === origin && action === "remove") return [];
            return [
              {
                origin: entry.origin,
                control: entry.control,
                enabled:
                  entry.origin === origin ? action === "enable" : entry.enabled,
              },
            ];
          }),
        },
        edit,
      );
      await reconcile();
      return true;
    }).then(respond, () => {
      respond(false);
    });
    return true;
  });
}
