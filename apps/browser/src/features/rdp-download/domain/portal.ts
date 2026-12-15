export { rdpPreferencesKey as preferenceKey } from "../../../core/settings-profiles/model";
export const runPrefix = "mods.rdp.run.";
export const downloadTimeout = 60_000;

export type Portal = {
  origin: string;
  path: string;
  desktop: string;
  account?: string;
};
export const microsoftAccountOrigin = "https://login.microsoftonline.com";
export type Run = {
  phase:
    "waiting" | "ready" | "requested" | "downloaded" | "connected" | "stopped";
  desktopDocumentId?: string;
  started?: number;
  portalRestarted?: boolean;
  signIn?: { documentId: string; deadline: number };
  f5Submitted?: boolean;
  f5Recovery?: "microsoft-visited" | "submitted";
  microsoftShortcuts?: ("username" | "password")[];
  microsoftSubmitted?: ("username" | "password")[];
  microsoftSecurityKey?: "options" | "selected";
  microsoftStatus?:
    | "looking-for-form"
    | "waiting-for-focus"
    | "sending-shortcut"
    | "helper-failed"
    | "waiting-for-fill"
    | "no-fill"
    | "submitting";
};
export type DownloadOption =
  "autoDownload" | "downloadAfterFlow" | "pauseDownloadWhenInactive";

export type Preferences = Partial<Record<DownloadOption, boolean>> & {
  enabled: boolean;
  portal?: Portal;
  policyOrigin?: string;
  autoSubmitF5?: boolean;
  nativeAutofill?: boolean;
  preferSecurityKey?: boolean;
};

export function portalAddress(url: string) {
  const address = URL.parse(url);
  return address?.protocol === "https:" &&
    !address.username &&
    !address.password
    ? address
    : null;
}

export function makePortal(
  url: string,
  label: string,
  account?: string,
): Portal | null {
  const address = portalAddress(url);
  const desktop = label.trim().replace(/\s+/g, " ");
  if (
    !address ||
    address.pathname !== "/vdesk/webtop.eui" ||
    !desktop ||
    desktop.length > 160
  ) {
    return null;
  }
  const email = account?.trim().toLowerCase();
  if (
    email &&
    (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
  )
    return null;
  return {
    origin: address.origin,
    path: address.pathname,
    desktop,
    ...(email ? { account: email } : {}),
  };
}

export function readPreferences(value: unknown): Preferences {
  if (typeof value !== "object" || value === null) return { enabled: true };
  const raw = value as Partial<Preferences>;
  const enabled = raw.enabled !== false;
  const policyOrigin =
    typeof raw.policyOrigin === "string" &&
    portalAddress(raw.policyOrigin)?.origin === raw.policyOrigin
      ? raw.policyOrigin
      : undefined;
  const preferences: Preferences = {
    enabled,
    ...(policyOrigin
      ? {
          policyOrigin,
          ...(raw.autoSubmitF5 === true ? { autoSubmitF5: true } : {}),
        }
      : {}),
    ...(raw.autoDownload === false ? { autoDownload: false } : {}),
    ...(raw.downloadAfterFlow === false ? { downloadAfterFlow: false } : {}),
    ...(raw.pauseDownloadWhenInactive === false
      ? { pauseDownloadWhenInactive: false }
      : {}),
  };
  const portal = raw.portal;
  if (
    !portal ||
    typeof portal.origin !== "string" ||
    typeof portal.path !== "string" ||
    typeof portal.desktop !== "string"
  ) {
    return preferences;
  }
  const parsed = makePortal(
    portal.origin + portal.path,
    portal.desktop,
    typeof portal.account === "string" ? portal.account : undefined,
  );
  return parsed?.origin === portal.origin && parsed.path === portal.path
    ? {
        ...preferences,
        portal: parsed,
        ...(parsed.account && raw.nativeAutofill === true
          ? { nativeAutofill: true }
          : {}),
        ...(parsed.account && raw.preferSecurityKey === true
          ? { preferSecurityKey: true }
          : {}),
      }
    : preferences;
}

export function isMicrosoftSignIn(url: URL) {
  return [
    "login.microsoftonline.com",
    "login.microsoft.com",
    "login.windows.net",
  ].includes(url.hostname);
}

export function isPortalDownload(
  item: {
    url: string;
    finalUrl: string;
    referrer: string;
    startTime: string;
  },
  portal: Portal,
  started: number,
) {
  const startTime = Date.parse(item.startTime);
  const referrer = portalAddress(item.referrer);
  const request = portalAddress(item.url);
  const response = portalAddress(item.finalUrl || item.url);
  return (
    startTime >= started &&
    startTime <= started + downloadTimeout &&
    request?.origin === portal.origin &&
    response?.origin === portal.origin &&
    referrer?.origin === portal.origin &&
    referrer.pathname === portal.path
  );
}

export function isExpectedDownload(
  item: Parameters<typeof isPortalDownload>[0] & { filename: string },
  portal: Portal,
  started: number,
) {
  return (
    /\.rdp$/i.test(item.filename) && isPortalDownload(item, portal, started)
  );
}
