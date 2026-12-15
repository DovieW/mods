import type { Tab } from "../../../contracts/browser";
import type {
  PlaybackAction,
  PlaybackPlayer,
  PlaybackTarget,
} from "../../../contracts/playback-speed";
import { comparePlayers, grantedAt, pagePolicy } from "../domain/settings";
import { configKey, playerSymbol, type PlaybackConfig } from "./config";

type ChromeAccess = Pick<typeof chrome, "storage" | "scripting"> & {
  tabs: { get(id: number): Promise<chrome.tabs.Tab> };
};
type Source = Pick<Tab, "id" | "url" | "windowId" | "incognito">;

export async function playbackConfig(chrome: ChromeAccess) {
  const value: unknown = (await chrome.storage.local.get(configKey))[configKey];
  return value as PlaybackConfig | undefined;
}

async function currentSource(chrome: ChromeAccess, source: Source) {
  const tab = await chrome.tabs.get(source.id).catch(() => undefined);
  return (
    tab?.active &&
    !tab.pendingUrl &&
    !tab.discarded &&
    !tab.frozen &&
    tab.windowId === source.windowId &&
    tab.url === source.url &&
    tab.incognito === source.incognito
  );
}

function discover(symbol: string) {
  const controller = Reflect.get(globalThis, Symbol.for(symbol)) as
    { list: () => PlaybackPlayer[] } | undefined;
  return controller?.list().slice(0, 32) ?? [];
}

function operate(
  symbol: string,
  id: number,
  action: PlaybackAction,
  address: string,
) {
  const controller = Reflect.get(globalThis, Symbol.for(symbol)) as
    | { act: (id: number, action: PlaybackAction, address: string) => boolean }
    | undefined;
  return controller?.act(id, action, address) === true;
}

export async function playbackTargets(
  chrome: ChromeAccess,
  source: Source,
  config: PlaybackConfig,
) {
  if (
    !pagePolicy(config.settings, config.rules, source.url) ||
    !grantedAt(config.origins, source.url) ||
    !(await currentSource(chrome, source))
  )
    return [];
  const main = { tabId: source.id };
  const results = await chrome.scripting
    .executeScript({
      target: { ...main, allFrames: true },
      func: discover,
      args: [playerSymbol],
    })
    .catch(() =>
      chrome.scripting.executeScript({
        target: main,
        func: discover,
        args: [playerSymbol],
      }),
    )
    .catch(() => []);
  return results
    .flatMap(({ result, documentId }) =>
      documentId
        ? (result ?? []).map((target) => ({ ...target, documentId }))
        : [],
    )
    .sort(comparePlayers)
    .slice(0, 32);
}

export async function actOnPlayback(
  chrome: ChromeAccess,
  source: Source,
  target: PlaybackTarget,
  action: PlaybackAction,
) {
  const config = await playbackConfig(chrome);
  if (
    !config ||
    !pagePolicy(config.settings, config.rules, source.url) ||
    !grantedAt(config.origins, source.url) ||
    !(await currentSource(chrome, source))
  )
    return false;
  const result = await chrome.scripting
    .executeScript({
      target: { tabId: source.id, documentIds: [target.documentId] },
      func: operate,
      args: [playerSymbol, target.id, action, source.url],
    })
    .catch(() => []);
  return result[0]?.result === true;
}
