import {
  editorProfile,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import {
  inspectAddress,
  maxAllowedHosts,
  normalizeHost,
  normalizeIgnoredCharacters,
} from "../domain/hosts";
import {
  allowedOrigins,
  dismissedHosts,
  dismissedKey,
  pendingKey,
  readDomainWarningSettings,
  settingsKey,
} from "./storage";

const channel = "domain-warning";
const maxPending = 64;
const warningStorageBudget = 9 * 1024 * 1024;

type Warning = {
  tabId: number;
  incognito: boolean;
  token: string;
  url: string;
  dismissed?: string[];
};

type Message = {
  target: string;
  type: string;
  value?: unknown;
  token?: unknown;
};

export function registerDomainWarning() {
  const warningPage = chrome.runtime.getURL("unicode-warning.html");
  const optionsPage = chrome.runtime.getURL("options.html");
  let queue: Promise<unknown> = Promise.resolve();
  let cachedWarnings: Warning[] | undefined;

  function enqueue<T>(task: () => Promise<T>) {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  }

  async function pendingWarnings() {
    if (cachedWarnings) return cachedWarnings;
    const stored: unknown = (await chrome.storage.session.get(pendingKey))[
      pendingKey
    ];
    cachedWarnings = Array.isArray(stored) ? (stored as Warning[]) : [];
    return cachedWarnings;
  }

  async function storeWarnings(warnings: Warning[]) {
    const next: Warning[] = [];
    let budget = warningStorageBudget;
    for (const warning of warnings.slice(-maxPending).reverse()) {
      // Four bytes per UTF-16 code unit covers the encoded text conservatively.
      budget -=
        4 * (warning.url.length + (warning.dismissed?.join("").length ?? 0)) +
        256;
      if (budget < 0) break;
      next.push(warning);
    }
    next.reverse();
    await chrome.storage.session.set({ [pendingKey]: next });
    cachedWarnings = next;
    return next;
  }

  async function warn(tabId: number, url: string, incognito: boolean) {
    const destination = inspectAddress(url);
    if (!destination) return;
    const config = await readDomainWarningSettings();
    if (
      !config.enabled ||
      config.allowedHosts.includes(destination.ascii) ||
      !inspectAddress(url, config.ignoredCharacters)
    )
      return;
    const origin = new URL(url);
    if (!(await chrome.permissions.contains({ origins: allowedOrigins })))
      return;
    const tab = await chrome.tabs.get(tabId);
    if (tab.url !== url || (tab.pendingUrl && tab.pendingUrl !== url)) return;

    const warnings = await pendingWarnings();
    const prior = warnings.find((warning) => warning.tabId === tabId);
    if (
      prior?.url === url ||
      (incognito
        ? prior?.dismissed?.includes(destination.ascii)
        : (await dismissedHosts()).includes(destination.ascii)) ||
      origin.username ||
      origin.password
    )
      return;
    const token = crypto.randomUUID();
    const warning = {
      tabId,
      incognito,
      token,
      url,
      ...(prior?.dismissed ? { dismissed: prior.dismissed } : {}),
    };
    const saved = await storeWarnings([
      ...warnings.filter((item) => item.tabId !== tabId),
      warning,
    ]);
    if (!saved.includes(warning)) return;
    try {
      const [result] = await chrome.scripting.executeScript({
        target: { tabId },
        injectImmediately: true,
        func: (expected, warningUrl) => {
          if (location.href !== expected) return false;
          location.replace(warningUrl);
          return true;
        },
        args: [url, warningPage + "#" + token],
      });
      if (result?.result === false) await clearUnopenedWarning(tabId, token);
    } catch {
      // Chrome can lose the injection result if the warning has already taken its place.
      const actual = await chrome.tabs.get(tabId).catch(() => undefined);
      const warningUrl = warningPage + "#" + token;
      if (actual?.url !== warningUrl && actual?.pendingUrl !== warningUrl)
        await clearUnopenedWarning(tabId, token);
    }
  }

  function releaseWarning(warnings: Warning[], entry: Warning) {
    const remaining = warnings.filter(({ tabId }) => tabId !== entry.tabId);
    if (entry.dismissed?.length) {
      remaining.push({ ...entry, token: "", url: "" });
    }
    return remaining;
  }

  async function clearUnopenedWarning(tabId: number, token: string) {
    const warnings = await pendingWarnings();
    const entry = warnings.find(
      (item) => item.tabId === tabId && item.token === token,
    );
    if (entry) await storeWarnings(releaseWarning(warnings, entry));
  }

  async function updateSettings(message: Message, edit?: string) {
    const config = await readDomainWarningSettings(edit);
    if (message.type === "enabled" && typeof message.value === "boolean") {
      config.enabled = message.value;
    } else if (
      message.type === "ignore" &&
      typeof message.value === "string" &&
      message.value.length <= 384
    ) {
      config.ignoredCharacters = normalizeIgnoredCharacters(message.value);
    } else {
      const host =
        typeof message.value === "string" && normalizeHost(message.value);
      if (!host)
        return { error: "Enter a Unicode hostname without a path or port." };
      if (message.type === "remove") {
        config.allowedHosts = config.allowedHosts.filter(
          (entry) => entry !== host,
        );
      } else if (message.type === "allow") {
        if (!config.allowedHosts.includes(host)) {
          if (config.allowedHosts.length >= maxAllowedHosts)
            return { error: "Remove an allowed hostname to make room." };
          config.allowedHosts = [...config.allowedHosts, host].sort();
        }
      } else return { error: "Unknown setting." };
    }
    await writeSettings("sync", { [settingsKey]: config }, edit);
    return { ok: true };
  }

  async function handleWarning(
    message: Message,
    sender: chrome.runtime.MessageSender,
  ) {
    if (
      sender.frameId !== 0 ||
      sender.tab?.id === undefined ||
      typeof message.token !== "string" ||
      sender.url !== warningPage + "#" + message.token
    )
      return;
    const warnings = await pendingWarnings();
    const entry = warnings.find(
      ({ tabId, token }) => tabId === sender.tab?.id && token === message.token,
    );
    if (!entry || entry.incognito !== sender.tab.incognito) return;
    const tab = await chrome.tabs.get(entry.tabId);
    if (tab.url !== sender.url) return;
    const host = inspectAddress(entry.url);
    if (!host) return;
    if (message.type === "read") return { host, incognito: entry.incognito };
    if (message.type === "back" || message.type === "close") {
      await storeWarnings(releaseWarning(warnings, entry));
      if (message.type === "close") await chrome.tabs.remove(entry.tabId);
      return { ok: true };
    }
    let resolved = entry;
    if (message.type === "always" && !entry.incognito) {
      const result = await updateSettings({
        target: channel,
        type: "allow",
        value: host.ascii,
      });
      if (result.error) return result;
    } else if (message.type === "dismiss") {
      if (entry.incognito) {
        resolved = {
          ...entry,
          dismissed: [...(entry.dismissed ?? []), host.ascii].slice(-32),
        };
      } else {
        const dismissed = await dismissedHosts();
        await chrome.storage.session.set({
          [dismissedKey]: [
            ...dismissed.filter((item) => item !== host.ascii),
            host.ascii,
          ].slice(-128),
        });
      }
    } else return;
    await storeWarnings(releaseWarning(warnings, resolved));
    return { url: entry.url };
  }

  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    const url =
      change.url ?? (change.status === "complete" ? tab.url : undefined);
    if (!url || url.startsWith(warningPage + "#")) return;
    const outstanding = cachedWarnings?.find((entry) => entry.tabId === tabId);
    if (outstanding?.url && outstanding.url !== url) {
      void enqueue(async () => {
        const warnings = await pendingWarnings();
        if (warnings.includes(outstanding))
          await storeWarnings(releaseWarning(warnings, outstanding));
      }).catch(() => {});
    }
    if (url.startsWith("http") && url.includes("xn--"))
      void enqueue(() => warn(tabId, url, tab.incognito)).catch(() => {});
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    void enqueue(async () => {
      const warnings = await pendingWarnings();
      if (warnings.some((entry) => entry.tabId === tabId))
        await storeWarnings(warnings.filter((entry) => entry.tabId !== tabId));
    }).catch(() => {});
  });
  chrome.runtime.onMessage.addListener((value: unknown, sender, respond) => {
    if (
      sender.id !== chrome.runtime.id ||
      !value ||
      typeof value !== "object" ||
      Reflect.get(value, "target") !== channel ||
      typeof Reflect.get(value, "type") !== "string"
    )
      return;
    const message = value as Message;
    const address = sender.url?.split(/[?#]/, 1)[0];
    if (address !== optionsPage && address !== warningPage) return;
    void enqueue(async () =>
      address === optionsPage && sender.frameId === 0
        ? updateSettings(message, editorProfile(sender.url))
        : handleWarning(message, sender),
    ).then(respond, () => {
      respond({ error: "Browser Mods could not finish this action." });
    });
    return true;
  });
}
