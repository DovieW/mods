import {
  mayChange,
  parseProfile,
  parseStates,
  planChanges,
  type Change,
  type Installed,
  type Profile,
} from "../domain/profiles";

const access: chrome.permissions.Permissions = { permissions: ["management"] };
const protectedKey = "mods.manager.protected";
const profilePrefix = "mods.manager.profile.";
const undoKey = "mods.manager.undo";
const writeLock = "browser-mods-extension-manager";

export const managerOptions = {
  access: () => chrome.permissions.contains(access),
  allow: () => chrome.permissions.request(access),
  async read() {
    const [all, preferences, local] = await Promise.all([
      chrome.management.getAll(),
      chrome.storage.sync.get(null),
      chrome.storage.local.get(undoKey),
    ]);
    const items: Installed[] = all.filter((item) => item.type === "extension");
    const protectedIds = new Set([
      chrome.runtime.id,
      ...Object.keys(parseStates(preferences[protectedKey]) ?? {}),
    ]);
    const profiles = Object.entries(preferences)
      .flatMap(([key, value]) => {
        if (!key.startsWith(profilePrefix)) return [];
        const profile = parseProfile(value);
        return profile ? [{ key, ...profile }] : [];
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    return {
      items,
      protectedIds,
      profiles,
      undo: parseStates(local[undoKey]),
      self: chrome.runtime.id,
    };
  },
  protect(id: string, protect: boolean) {
    return navigator.locks.request(writeLock, async () => {
      if (id === chrome.runtime.id) return;
      const before = await chrome.storage.sync.get(protectedKey);
      const next = Object.fromEntries(
        Object.entries(parseStates(before[protectedKey]) ?? {}).filter(
          ([key]) => key !== id,
        ),
      );
      if (protect) next[id] = true;
      if (!parseStates(next)) throw Error("Protect up to 128 extensions.");
      await chrome.storage.sync.set({ [protectedKey]: next });
    });
  },
  saveProfile(profile: Profile, key?: string) {
    return navigator.locks.request(writeLock, async () => {
      if (!parseProfile(profile))
        throw Error("Enter a profile name and include up to 128 extensions.");
      if (!key) {
        const keys = Object.keys(await chrome.storage.sync.get(null));
        if (
          keys.filter((value) => value.startsWith(profilePrefix)).length >= 16
        )
          throw Error("You can save up to 16 extension profiles.");
      }
      await chrome.storage.sync.set({
        [key ?? profilePrefix + crypto.randomUUID()]: profile,
      });
    });
  },
  removeProfile: (key: string) =>
    navigator.locks.request(writeLock, () => chrome.storage.sync.remove(key)),
  apply(changes: Change[], undo: boolean, bulk: boolean) {
    return navigator.locks.request(writeLock, async () => {
      const current = await managerOptions.read();
      const desired = Object.fromEntries(
        changes.map((change) => [change.id, change.after]),
      );
      const valid = planChanges(
        current.items,
        desired,
        current.protectedIds,
        bulk,
      );
      if (
        valid.changes.length !== changes.length ||
        changes.some((change, index) => {
          const actual = valid.changes[index];
          return (
            !actual ||
            change.id !== actual.id ||
            change.before !== actual.before
          );
        })
      )
        throw Error("Installed extensions changed. Preview the changes again.");
      if (
        undo &&
        changes.some((change) => current.undo?.[change.id] !== change.after)
      )
        throw Error(
          "Another change replaced this undo snapshot. Open Undo again.",
        );
      if (!changes.length || !parseStates(desired))
        throw Error("Apply up to 128 changes at a time.");
      if (!undo) {
        await chrome.storage.local.set({
          [undoKey]: Object.fromEntries(
            changes.map((change) => [change.id, change.before]),
          ),
        });
      }
      const failed: string[] = [];
      // Issue the calls together from the authorized Options gesture. Bulk
      // changes exclude extensions that require a permission-increase prompt.
      const results = await Promise.allSettled(
        changes.map(async (change) => {
          const item = current.items.find(({ id }) => id === change.id);
          if (!item || !mayChange(item, change.after, current.protectedIds))
            throw Error();
          await chrome.management.setEnabled(change.id, change.after);
        }),
      );
      results.forEach((result, index) => {
        if (result.status === "rejected")
          failed.push(changes[index]?.name ?? "Unknown extension");
      });
      const previous = current.undo;
      if (undo && previous) {
        const remaining = Object.fromEntries(
          Object.entries(previous).filter(([id]) => {
            const index = changes.findIndex((change) => change.id === id);
            if (index >= 0) return results[index]?.status === "rejected";
            return (
              current.items.find((item) => item.id === id)?.enabled !==
              previous[id]
            );
          }),
        );
        if (Object.keys(remaining).length)
          await chrome.storage.local.set({ [undoKey]: remaining });
        else await chrome.storage.local.remove(undoKey);
      }
      return failed;
    });
  },
  watch(refresh: () => void) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        refresh();
      }, 50);
    };
    const events = [
      chrome.management.onInstalled,
      chrome.management.onUninstalled,
      chrome.management.onEnabled,
      chrome.management.onDisabled,
      chrome.storage.sync.onChanged,
      chrome.storage.local.onChanged,
      chrome.permissions.onRemoved,
    ];
    for (const event of events) event.addListener(changed);
    return () => {
      clearTimeout(timer);
      for (const event of events) event.removeListener(changed);
    };
  },
};
