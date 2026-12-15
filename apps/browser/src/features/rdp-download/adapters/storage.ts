import {
  editorProfile,
  readSettings,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import {
  preferenceKey,
  microsoftAccountOrigin,
  isMicrosoftSignIn,
  portalAddress,
  readPreferences,
  runPrefix,
  type Portal,
  type DownloadOption,
} from "../domain/portal";
import { nativeHost, requestDesktopAccess } from "./native";

export async function loadRdpPreferences() {
  return readPreferences(
    (await readSettings("local", preferenceKey, editorProfile()))[
      preferenceKey
    ],
  );
}

export async function rdpSiteRequirements() {
  const { portal, enabled, policyOrigin, preferSecurityKey } =
    await loadRdpPreferences();
  if (!enabled) return [];
  const f5 = [portal?.origin, policyOrigin].filter(
    (origin): origin is string => !!origin,
  );
  return [
    ...[...new Set(f5)].map((origin) => [origin + "/*"]),
    ...(portal?.account || preferSecurityKey
      ? [[microsoftAccountOrigin + "/*"]]
      : []),
  ];
}

export async function configurePortal(portal: Portal) {
  if (
    !(await chrome.permissions.request({
      origins: [
        portal.origin + "/*",
        ...(portal.account ? [microsoftAccountOrigin + "/*"] : []),
      ],
      permissions: ["downloads"],
    }))
  )
    throw Error("Portal access was declined.");
  const current = await loadRdpPreferences();
  await writeSettings("local", { [preferenceKey]: { ...current, portal } });
}

export async function enableRdp(enabled: boolean) {
  const current = await loadRdpPreferences();
  await writeSettings("local", { [preferenceKey]: { ...current, enabled } });
}

export async function setRdpDownloadOption(
  option: DownloadOption,
  enabled: boolean,
) {
  const current = await loadRdpPreferences();
  await writeSettings("local", {
    [preferenceKey]: { ...current, [option]: enabled },
  });
}

export async function setPolicyAcceptance(origin: string, enabled: boolean) {
  if (
    enabled &&
    !(await chrome.permissions.request({ origins: [origin + "/*"] }))
  )
    throw Error("Portal access was declined.");
  const current = await loadRdpPreferences();
  await writeSettings("local", {
    [preferenceKey]: {
      ...current,
      policyOrigin: enabled ? origin : null,
      autoSubmitF5:
        current.policyOrigin === origin &&
        enabled &&
        current.autoSubmitF5 === true,
    },
  });
}

export async function setAutoSubmitF5(enabled: boolean) {
  const current = await loadRdpPreferences();
  await writeSettings("local", {
    [preferenceKey]: { ...current, autoSubmitF5: enabled },
  });
}

export async function readRdpRun(tabId: number) {
  const key = `${runPrefix}${tabId}`;
  return (await chrome.storage.session.get(key))[key] as
    import("../domain/portal").Run | undefined;
}

export async function hasRdpToolbarTool(tab: {
  id: number | undefined;
  url: string;
}) {
  const url = portalAddress(tab.url);
  if (!url) return false;
  const { portal, policyOrigin } = await loadRdpPreferences();
  if (url.origin === portal?.origin || url.origin === policyOrigin) return true;
  if (url.pathname === "/vdesk/webtop.eui" || url.pathname === "/my.policy")
    return true;
  return (
    tab.id !== undefined &&
    isMicrosoftSignIn(url) &&
    (await readRdpRun(tab.id))?.phase === "waiting"
  );
}

export async function setNativeAutofill(enabled: boolean) {
  if (enabled) {
    await requestDesktopAccess();
    const response: unknown = await chrome.runtime
      .sendNativeMessage(nativeHost, { action: "status" })
      .catch(() => null);
    if (
      !response ||
      typeof response !== "object" ||
      !("ready" in response) ||
      response.ready !== true
    )
      throw Error("The Browser Mods desktop helper is unavailable.");
  }
  const current = await loadRdpPreferences();
  await writeSettings("local", {
    [preferenceKey]: { ...current, nativeAutofill: enabled },
  });
}

export async function setPreferSecurityKey(enabled: boolean) {
  if (
    enabled &&
    !(await chrome.permissions.request({
      origins: [microsoftAccountOrigin + "/*"],
    }))
  )
    throw Error("Microsoft sign-in access was declined.");
  const current = await loadRdpPreferences();
  await writeSettings("local", {
    [preferenceKey]: { ...current, preferSecurityKey: enabled },
  });
}
