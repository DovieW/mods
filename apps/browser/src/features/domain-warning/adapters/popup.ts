import { inspectAddress } from "../domain/hosts";
import {
  allowedOrigins,
  dismissedHosts,
  hasTabException,
  readDomainWarningSettings,
} from "./storage";

export async function domainWarningPreview(
  url: string,
  tabId: number,
  incognito: boolean,
) {
  if (!URL.canParse(url)) return;
  const page = new URL(url);
  if (!/^https?:$/.test(page.protocol)) return;
  const settings = await readDomainWarningSettings();
  const host = inspectAddress(page.href);
  const ascii = page.hostname.replace(/\.$/, "");
  const unicode = host?.labels.map(({ value }) => value).join(".");
  const temporary =
    host &&
    (incognito
      ? await hasTabException(ascii, tabId)
      : (await dismissedHosts()).includes(ascii));
  const exception = settings.allowedHosts.includes(ascii)
    ? "Always allowed"
    : host && !inspectAddress(page.href, settings.ignoredCharacters)
      ? "Characters ignored"
      : temporary
        ? incognito
          ? "Allowed in this tab"
          : "Allowed for this session"
        : undefined;
  const status = !settings.enabled
    ? "Warning off"
    : (await chrome.permissions.contains({ origins: allowedOrigins }))
      ? "Warning on"
      : "Site access needed";
  return { ascii, unicode, exception, status };
}
