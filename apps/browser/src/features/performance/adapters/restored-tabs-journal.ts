import { z } from "zod";
import type { Tab } from "../../../contracts/browser";
import {
  PAUSED_TAB_ADDRESS_MESSAGE,
  PAUSED_TAB_HASH_PREFIX,
} from "../../../contracts/performance";
import type { BrowserPort } from "../../../platform/chrome/browser";
import {
  maxRestoredTabs,
  nativeNewTabFallback,
  pausedTabBase,
  pausedTabToken,
  pausedTabTokenFromUrl,
  pausedTabUrl,
  restoredAddress,
} from "../domain/restored-tabs";

const journalKey = "mods.performance.pausedTabs.v1";
const generationKey = "mods.performance.pausedTabs.generation";
const maxStoredAddresses = 2_097_152;
const upgradeWindowMs = 3_000;
const upgradeBatch = 16;

const ownerSchema = z.object({
  id: z.number().int().nonnegative(),
  windowId: z.number().int().nonnegative(),
  index: z.number().int().nonnegative(),
  pinned: z.boolean(),
  groupId: z.number().int().min(-1),
  generation: z.uuid(),
});
const rowSchema = z.object({
  token: z.uuid(),
  address: z.string().max(65_536),
  owner: ownerSchema.optional(),
});
type Owner = z.infer<typeof ownerSchema>;
type Row = z.infer<typeof rowSchema>;
type Rows = Map<string, Row>;

function tabOwner(tab: Tab, generation: string): Owner {
  const { id, windowId, index, pinned, groupId } = tab;
  return { id, windowId, index, pinned, groupId, generation };
}

function committedToken(url: string) {
  const virtual = pausedTabTokenFromUrl(url);
  if (virtual) return virtual;
  const physical = URL.parse(url);
  if (physical?.protocol === "chrome-extension:")
    return pausedTabToken(physical.hash);
}

function currentMarker(tab: Tab, token: string) {
  const marker = pausedTabUrl(token);
  return (
    !tab.incognito &&
    tab.url === marker &&
    (!tab.pendingUrl || tab.pendingUrl === marker)
  );
}

function isFallback(url: string) {
  return url === pausedTabBase || url === nativeNewTabFallback;
}

function nativeFallback(tab: Tab, owner: Owner) {
  return (
    !tab.incognito &&
    tab.id === owner.id &&
    tab.windowId === owner.windowId &&
    isFallback(tab.url) &&
    (!tab.pendingUrl || isFallback(tab.pendingUrl))
  );
}

export function createRestoredTabsJournal(api: BrowserPort) {
  const ownPage = api.runtime.getURL("newtab.html");
  let loaded: Promise<Rows> | undefined;
  let generation: Promise<string> | undefined;
  let queue = Promise.resolve<unknown>(undefined);
  let updateUntil = 0;
  const checking = new Set<number>();
  const reserved = new Set<string>();
  let ownerTokens: Map<number, string> | undefined;

  function indexOwners(rows: Rows) {
    ownerTokens = new Map();
    for (const { owner, token } of rows.values()) {
      if (owner) ownerTokens.set(owner.id, token);
    }
    return rows;
  }

  function records() {
    loaded ??= (async () => {
      const stored = await api.storage.local.get(journalKey);
      const result = z
        .array(rowSchema)
        .max(maxRestoredTabs)
        .safeParse(stored[journalKey]);
      const rows: Rows = new Map();
      if (result.success) {
        for (const row of result.data) {
          if (restoredAddress(row.address)) rows.set(row.token, row);
        }
      }
      return indexOwners(rows);
    })().catch((error: unknown) => {
      loaded = undefined;
      throw error;
    });
    return loaded;
  }

  function currentGeneration() {
    generation ??= (async () => {
      const stored = await api.storage.session.get(generationKey);
      const prior = z.uuid().safeParse(stored[generationKey]);
      if (prior.success) return prior.data;
      const next = crypto.randomUUID();
      await api.storage.session.set({ [generationKey]: next });
      return next;
    })();
    return generation;
  }

  async function persist(rows: Rows) {
    if (rows.size) {
      await api.storage.local.set({ [journalKey]: [...rows.values()] });
    } else {
      await api.storage.local.remove(journalKey);
    }
    loaded = Promise.resolve(indexOwners(rows));
  }

  function enqueue<T>(job: () => Promise<T>) {
    const work = queue.then(job);
    queue = work.catch(() => undefined);
    return work;
  }

  function remember(targets: { tab: Tab; address: string }[]) {
    return enqueue(async () => {
      if (!targets.length) return [];
      const next = new Map(await records());
      const current = await currentGeneration();
      let length = [...next.values()].reduce(
        (sum, row) => sum + row.address.length,
        0,
      );
      const closed = [...next.values()].filter((row) => !row.owner);
      const plans: { tab: Tab; token: string; address: string }[] = [];
      for (const { tab, address } of targets) {
        while (
          (next.size >= maxRestoredTabs ||
            length + address.length > maxStoredAddresses) &&
          closed.length
        ) {
          const oldest = closed.shift();
          if (!oldest) break;
          next.delete(oldest.token);
          length -= oldest.address.length;
        }
        if (
          next.size >= maxRestoredTabs ||
          length + address.length > maxStoredAddresses
        )
          break;
        const token = crypto.randomUUID();
        plans.push({ tab, token, address });
        next.set(token, { token, address, owner: tabOwner(tab, current) });
        length += address.length;
      }
      if (plans.length) {
        for (const { token } of plans) reserved.add(token);
        try {
          await persist(next);
        } catch (error) {
          for (const { token } of plans) reserved.delete(token);
          throw error;
        }
      }
      return plans;
    });
  }

  function release(tokens: string[]) {
    return enqueue(async () => {
      if (!tokens.length) return;
      const next = new Map(await records());
      for (const token of tokens) {
        reserved.delete(token);
        next.delete(token);
      }
      await persist(next);
    });
  }

  function claim(id: number, token: string) {
    return enqueue(async () => {
      const snapshot = await records();
      const row = snapshot.get(token);
      if (!row) return null;
      const current = await currentGeneration();
      if (
        row.owner &&
        row.owner.id !== id &&
        row.owner.generation === current
      ) {
        const original = await api.tabs
          .get(row.owner.id)
          .catch(() => undefined);
        if (original && currentMarker(original, token)) return null;
      }
      const tab = await api.tabs.get(id).catch(() => undefined);
      if (!tab || !currentMarker(tab, token)) return null;
      const owner = tabOwner(tab, current);
      if (
        row.owner?.id === owner.id &&
        row.owner.windowId === owner.windowId &&
        row.owner.index === owner.index &&
        row.owner.pinned === owner.pinned &&
        row.owner.groupId === owner.groupId &&
        row.owner.generation === owner.generation
      )
        return row.address;
      const next = new Map(snapshot);
      next.set(token, { ...row, owner });
      await persist(next);
      return row.address;
    });
  }

  async function rebind(tabs: Tab[]) {
    await enqueue(async () => {
      const next = new Map(await records());
      if (!next.size) return;
      // Chrome assigned fresh IDs for this browser process. Retain the token
      // for Chrome's recently closed tab history, and rebind open placeholders.
      const live = new Map<string, Tab>();
      for (const tab of tabs) {
        const token = pausedTabTokenFromUrl(tab.url);
        if (token && currentMarker(tab, token) && !live.has(token))
          live.set(token, tab);
      }
      let changed = false;
      const current = live.size ? await currentGeneration() : undefined;
      for (const [token, row] of next) {
        const tab = live.get(token);
        if (tab && current) {
          next.set(token, { ...row, owner: tabOwner(tab, current) });
          changed = true;
        } else if (row.owner) {
          next.set(token, { token, address: row.address });
          changed = true;
        }
      }
      if (changed) await persist(next);
    });
  }

  async function replay(row: Row) {
    const { owner, token } = row;
    if (!owner || Date.now() > updateUntil || checking.has(owner.id)) return;
    checking.add(owner.id);
    try {
      if (owner.generation === (await currentGeneration())) return;
      const live = await api.tabs.get(owner.id).catch(() => undefined);
      if (!live || pausedTabTokenFromUrl(live.url) === token) return;
      if (Date.now() <= updateUntil && nativeFallback(live, owner))
        await api.tabs.update(live.id, { url: pausedTabUrl(token) });
    } finally {
      checking.delete(owner.id);
    }
  }

  function abandon(id: number, token: string, preserve: boolean) {
    return enqueue(async () => {
      const next = new Map(await records());
      const row = next.get(token);
      if (!row || row.owner?.id !== id) return;
      reserved.delete(token);
      next.delete(token);
      // Chrome can reopen this marker from its own recently closed history.
      if (preserve) next.set(token, { token, address: row.address });
      await persist(next);
    });
  }

  async function changed(
    tabId: number,
    change: chrome.tabs.OnUpdatedInfo,
    tab: chrome.tabs.Tab,
  ) {
    const snapshot = await records();
    const token = committedToken(tab.url ?? "");
    if (token && snapshot.has(token)) {
      reserved.delete(token);
      // Chrome reports the virtual marker when it commits, but a competing
      // New Tab override may have received it. Check our own top-frame context.
      const own = await api.runtime.getContexts({
        contextTypes: ["TAB"],
        tabIds: [tabId],
        frameIds: [0],
        documentUrls: [ownPage + PAUSED_TAB_HASH_PREFIX + token],
      });
      if (own.length) return;
      const row = snapshot.get(token);
      if (!row || row.owner?.id !== tabId) return;
      const live = await api.tabs.get(tabId).catch(() => undefined);
      if (
        live &&
        !live.incognito &&
        live.windowId === row.owner.windowId &&
        committedToken(live.url) === token &&
        (!live.pendingUrl || committedToken(live.pendingUrl) === token)
      )
        await api.tabs.update(tabId, { url: row.address });
      return;
    }

    if (!change.url) return;
    const owned = ownerTokens?.get(tabId);
    const row = owned ? snapshot.get(owned) : undefined;
    if (!row?.owner) return;
    // An original load can commit while its pause plan is being persisted
    // or before Chrome accepts the placeholder navigation.
    if (reserved.has(row.token) && change.url === row.address) return;
    if (
      isFallback(change.url) &&
      row.owner.generation !== (await currentGeneration())
    ) {
      await replay(row);
      return;
    }
    await abandon(tabId, row.token, change.url !== row.address);
  }

  api.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (
      !message ||
      typeof message !== "object" ||
      !("type" in message) ||
      message.type !== PAUSED_TAB_ADDRESS_MESSAGE ||
      !("token" in message) ||
      typeof message.token !== "string" ||
      sender.id !== api.runtime.id ||
      sender.frameId !== 0 ||
      sender.tab?.id === undefined
    )
      return;
    const token = pausedTabToken(PAUSED_TAB_HASH_PREFIX + message.token);
    if (
      !token ||
      !(
        sender.url === ownPage + PAUSED_TAB_HASH_PREFIX + token ||
        sender.url === pausedTabUrl(token)
      )
    )
      return;
    const { id } = sender.tab;
    void claim(id, token).then(respond, () => {
      respond(null);
    });
    return true;
  });

  api.tabs.onUpdated.addListener((id, change, tab) => {
    if (!change.url && change.status !== "complete") return;
    const token = committedToken(tab.url ?? "");
    if (ownerTokens && !ownerTokens.has(id) && !token) return;
    if (change.url || token)
      void changed(id, change, tab).catch(() => undefined);
  });

  api.tabs.onRemoved.addListener((id) => {
    if (ownerTokens && !ownerTokens.has(id)) return;
    void (async () => {
      await records();
      const token = ownerTokens?.get(id);
      if (token) await abandon(id, token, true);
    })().catch(() => undefined);
  });

  api.runtime.onInstalled.addListener(({ reason }) => {
    if (reason !== "update") return;
    updateUntil = Date.now() + upgradeWindowMs;
    void (async () => {
      const candidates = [...(await records()).values()].filter(
        ({ owner }) => owner,
      );
      for (let i = 0; i < candidates.length; i += upgradeBatch) {
        if (Date.now() > updateUntil) return;
        await Promise.all(
          candidates
            .slice(i, i + upgradeBatch)
            .map((row) => replay(row).catch(() => undefined)),
        );
      }
    })().catch(() => undefined);
  });

  return {
    remember,
    release,
    rebind,
    async hasEntries() {
      return (await records()).size > 0;
    },
  };
}
