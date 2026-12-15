import {
  activeEditor,
  deviceValues,
  editorParameter,
  extraPortableKeys,
  effectiveSyncPrefix,
  equalProfileSettings,
  initialProfiles,
  isDeviceSetting,
  isProfileKey,
  isRuleList,
  isWebmcpMuteKey,
  maxEffectiveRules,
  newTabBackgroundKey,
  newTabLegacyKey,
  newProfileName,
  mergeSetting,
  mergeDeviceValues,
  rdpPreferencesKey,
  personalId,
  profileId,
  profileStateKey,
  profilesActiveKey,
  readProfile,
  readProfileState,
  resolveProfiles,
  sharedProfilePrefix,
  shareableValues,
  type Profile,
  type ProfileState,
  type SettingValues,
} from "../../core/settings-profiles/model";
import {
  dailyProfileAlarm,
  dailyProfileMinutes,
} from "../../core/settings-profiles/recovery";
import {
  captureProfileRecovery,
  readProfileRecovery,
} from "./settings-profile-recovery";

type Area = "local" | "sync";
const lock = "browser-mods-settings-profiles";
const chunkSize = 4500;
const coverageKey = "mods.settingsProfiles.portableSettings.v2";

export function editorProfile(
  address = (globalThis as Partial<typeof globalThis>).location?.href,
) {
  const url = address && URL.parse(address);
  if (
    !url ||
    url.protocol !== "chrome-extension:" ||
    url.pathname !== "/options.html"
  )
    return;
  const id = url.searchParams.get(editorParameter);
  return profileId(id) ? id : activeEditor;
}

async function savedState(storage = chrome.storage) {
  const value: unknown = (await storage.local.get(profileStateKey))[
    profileStateKey
  ];
  if (value === undefined) return;
  const state = readProfileState(value);
  if (!state) throw Error("The saved settings profiles could not be read.");
  return state;
}

function profileForEditor(state: ProfileState, id: string) {
  const target = id === activeEditor ? targetProfile(state) : id;
  return target === personalId
    ? state.profiles[0]
    : state.profiles.find((profile) => profile.id === target);
}

function editorValues(state: ProfileState, profile: Profile, keys: string[]) {
  const inherited = resolveProfiles(state).values;
  const portable = shareableValues(inherited);
  return Object.fromEntries(
    keys.flatMap((key) => {
      if (Object.hasOwn(profile.values, key))
        return [
          [
            key,
            mergeSetting(
              key,
              key === rdpPreferencesKey ? portable[key] : inherited[key],
              profile.values[key],
            ),
          ],
        ];
      return !isRuleList(key) &&
        !isDeviceSetting(key) &&
        Object.hasOwn(inherited, key)
        ? [[key, key === rdpPreferencesKey ? portable[key] : inherited[key]]]
        : [];
    }),
  );
}

export async function readSettings(
  area: Area,
  key: string | string[],
  edit?: string,
  storage = chrome.storage,
): Promise<SettingValues> {
  const keys = typeof key === "string" ? [key] : key;
  const profiled = keys.filter((name) => isProfileKey(area, name));
  const remaining = keys.filter((name) => !isProfileKey(area, name));
  if (edit && profiled.length) {
    const state = await savedState(storage);
    if (state) {
      const profile = profileForEditor(state, edit);
      if (!profile) throw Error("This settings profile is unavailable.");
      return {
        ...(remaining.length ? await storage[area].get(remaining) : {}),
        ...editorValues(state, profile, profiled),
      };
    }
  }
  if (area === "local") return storage.local.get(keys);
  if (!profiled.length) return storage.sync.get(keys);
  const result = await storage.local.get([
    profilesActiveKey,
    ...profiled.map((name) => effectiveSyncPrefix + name),
  ]);
  if (result[profilesActiveKey] !== true) return storage.sync.get(keys);
  return {
    ...(remaining.length ? await storage.sync.get(remaining) : {}),
    ...Object.fromEntries(
      profiled.map((name) => [name, result[effectiveSyncPrefix + name]]),
    ),
  };
}

export function settingChanges(
  changes: Record<string, chrome.storage.StorageChange>,
  area: string,
  expected: Area,
  editor = false,
): Record<string, chrome.storage.StorageChange> {
  if (expected === "sync" && area === "local") {
    const local = Object.entries(changes).flatMap(([key, value]) =>
      key.startsWith(effectiveSyncPrefix)
        ? ([[key.slice(effectiveSyncPrefix.length), value]] as const)
        : [],
    );
    return Object.fromEntries([
      ...local,
      ...profileEditChange(changes, editor),
    ]);
  }
  if (area === expected)
    return {
      ...changes,
      ...Object.fromEntries(profileEditChange(changes, editor)),
    };
  return {};
}

function profileEditChange(
  changes: Record<string, chrome.storage.StorageChange>,
  editor: boolean,
) {
  if (!editor || !(profileStateKey in changes)) return [];
  const change = changes[profileStateKey];
  const id = editorProfile();
  if (!id) return [];
  const before = readProfileState(change.oldValue);
  const after = readProfileState(change.newValue);
  const old = before && profileForEditor(before, id);
  const next = after && profileForEditor(after, id);
  const keys = new Set([
    ...Object.keys(old?.values ?? {}),
    ...Object.keys(next?.values ?? {}),
  ]);
  if (old?.id !== next?.id && before && after) {
    for (const key of [
      ...Object.keys(resolveProfiles(before).values),
      ...Object.keys(resolveProfiles(after).values),
    ])
      keys.add(key);
  }
  return [...keys].flatMap((key) => {
    const oldValue = old?.values[key],
      newValue = next?.values[key];
    return JSON.stringify(oldValue) === JSON.stringify(newValue)
      ? []
      : ([[key, { oldValue, newValue }]] as const);
  });
}

async function project(
  state: ProfileState,
  old: ProfileState | undefined,
  storage = chrome.storage,
  migrated = false,
) {
  const now = resolveProfiles(state).values;
  for (const [key, value] of Object.entries(now)) {
    if (
      isRuleList(key) &&
      Array.isArray(value) &&
      value.length > maxEffectiveRules
    )
      throw Error(
        `Enabled profiles can contain up to ${maxEffectiveRules} rules of each kind.`,
      );
  }
  const prior = old
    ? resolveProfiles(old).values
    : (state.profiles[0]?.values ?? {});
  const keys = new Set([...Object.keys(now), ...Object.keys(prior)]);
  const updates: SettingValues = {};
  for (const key of keys) {
    const sync = isProfileKey("sync", key);
    if (old && JSON.stringify(now[key]) === JSON.stringify(prior[key]))
      continue;
    if (
      !old &&
      !sync &&
      key !== newTabBackgroundKey &&
      JSON.stringify(now[key]) === JSON.stringify(prior[key])
    )
      continue;
    updates[sync ? effectiveSyncPrefix + key : key] = now[key] ?? null;
  }
  await storage.local.set({
    ...updates,
    [profilesActiveKey]: true,
    [profileStateKey]: state,
    ...(migrated || !old ? { [coverageKey]: true } : {}),
  });
}

async function legacy(storage = chrome.storage) {
  const [local, sync] = await Promise.all([
    storage.local.get(null),
    storage.sync.get(null),
  ]);
  try {
    const background: unknown = JSON.parse(
      globalThis.localStorage.getItem(newTabLegacyKey) ?? "null",
    );
    if (
      background &&
      typeof background === "object" &&
      !Array.isArray(background)
    )
      local[newTabBackgroundKey] = background;
  } catch {
    // The browser may deny localStorage, or the old value may be unreadable.
  }
  return initialProfiles(
    crypto.randomUUID(),
    Object.assign(
      Object.fromEntries(
        Object.entries(local).filter(([key]) => isProfileKey("local", key)),
      ),
      Object.fromEntries(
        Object.entries(sync).filter(([key]) => isProfileKey("sync", key)),
      ),
    ),
  );
}

type SharedProfile = {
  header: string;
  count: number;
  profile?: Profile;
};
function fromShared(entries: SettingValues) {
  const profiles: SharedProfile[] = [];
  for (const [key, raw] of Object.entries(entries)) {
    if (!key.startsWith(sharedProfilePrefix)) continue;
    const id = key.slice(sharedProfilePrefix.length);
    if (!profileId(id) || !raw || typeof raw !== "object") continue;
    const { revision, count } = raw as { revision?: unknown; count?: unknown };
    if (
      typeof revision !== "string" ||
      typeof count !== "number" ||
      !Number.isInteger(count) ||
      count < 0 ||
      count > 22
    )
      continue;
    if (!count) {
      profiles.push({ header: id, count });
      continue;
    }
    const chunks: string[] = [];
    for (let index = 0; index < count; index++) {
      const item = entries[`${key}.${index}`] as
        { revision?: unknown; chunk?: unknown } | undefined;
      if (
        item?.revision !== revision ||
        typeof item.chunk !== "string" ||
        item.chunk.length > chunkSize
      )
        break;
      chunks.push(item.chunk);
    }
    if (chunks.length !== count) continue;
    try {
      const bytes = Uint8Array.from(atob(chunks.join("")), (char) =>
        char.charCodeAt(0),
      );
      const profile = readProfile(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      );
      if (profile?.id === id && profile.shared)
        profiles.push({
          header: id,
          count,
          profile: { ...profile, values: shareableValues(profile.values) },
        });
    } catch {
      // Wait for a complete, valid snapshot. A partial sync must preserve local state.
    }
  }
  return profiles;
}

async function publish(profile: Profile, storage = chrome.storage) {
  const key = sharedProfilePrefix + profile.id;
  const entries = await storage.sync.get(null);
  const revision = crypto.randomUUID();
  let encoded = "";
  if (profile.shared) {
    for (const byte of new TextEncoder().encode(
      JSON.stringify({ ...profile, values: shareableValues(profile.values) }),
    ))
      encoded += String.fromCharCode(byte);
    encoded = btoa(encoded);
  }
  const count = Math.ceil(encoded.length / chunkSize);
  if (count > 22)
    throw Error(
      "This profile exceeds Chrome Sync storage. Keep it device only.",
    );
  const changes: SettingValues = { [key]: { revision, count } };
  for (let i = 0; i < count; i++)
    changes[`${key}.${i}`] = {
      revision,
      chunk: encoded.slice(i * chunkSize, (i + 1) * chunkSize),
    };
  await storage.sync.set(changes);
  const obsolete = Object.keys(entries).filter(
    (name) => name.startsWith(key + ".") && !Object.hasOwn(changes, name),
  );
  if (obsolete.length) await storage.sync.remove(obsolete).catch(() => {});
}

async function refreshShared(state: ProfileState, storage = chrome.storage) {
  const remote = fromShared(await storage.sync.get(null));
  const profiles = new Map(
    state.profiles.map((profile) => [profile.id, profile]),
  );
  const replaced: Profile[] = [];
  for (const { header, profile } of remote) {
    const saved = profiles.get(header);
    if (profile) {
      // Each installation starts with its own Personal data. Receiving a shared
      // snapshot must never replace a local profile that has not opted in.
      if (!saved || saved.shared) {
        if (saved) {
          const portable = shareableValues(saved.values);
          if (
            Object.keys(portable).length &&
            !Object.keys(profile.values).length
          )
            continue;
          const unchanged = equalProfileSettings(portable, profile.values);
          if (unchanged && saved.name === profile.name) continue;
          replaced.push(saved);
        }
        profiles.set(header, {
          ...profile,
          values: mergeDeviceValues(
            profile.values,
            deviceValues(saved?.values ?? {}),
          ),
        });
      }
    } else if (saved?.shared) profiles.set(header, { ...saved, shared: false });
  }
  if (replaced.length)
    await captureProfileRecovery(replaced, "incoming", storage);
  return { ...state, profiles: [...profiles.values()] };
}

async function refreshProfiles(
  previous: ProfileState,
  storage = chrome.storage,
) {
  const state = await refreshShared(previous, storage);
  if ((await storage.local.get(coverageKey))[coverageKey] === true)
    return { state, migrated: false };
  const local = await storage.local.get(null);
  const added = Object.fromEntries(
    Object.entries(local).filter(
      ([key]) =>
        extraPortableKeys.some((existing) => existing === key) ||
        isWebmcpMuteKey(key),
    ),
  );
  const prior = new Map(
    previous.profiles.map((profile) => [profile.id, profile]),
  );
  const profiles = [];
  for (const [index, profile] of state.profiles.entries()) {
    const old = prior.get(profile.id);
    const previousRdp = shareableValues(old?.values ?? {})[rdpPreferencesKey];
    const latestRdp = profile.values[rdpPreferencesKey];
    const values = { ...(index === 0 ? added : {}), ...profile.values };
    if (previousRdp !== undefined)
      values[rdpPreferencesKey] = mergeSetting(
        rdpPreferencesKey,
        previousRdp,
        latestRdp ?? previousRdp,
      );
    if (
      profile.shared &&
      JSON.stringify(shareableValues(values)) !==
        JSON.stringify(shareableValues(profile.values))
    )
      await publish({ ...profile, values }, storage);
    profiles.push({ ...profile, values });
  }
  return { state: { ...state, profiles }, migrated: true };
}

function locked<T>(task: () => Promise<T>) {
  const locks = (globalThis as Partial<typeof globalThis>).navigator?.locks;
  return locks ? locks.request(lock, task) : task();
}

export async function readEditingProfile() {
  const state = await savedState();
  if (state) return profileForEditor(state, editorProfile() ?? activeEditor);
}

export async function legacySettingsProfileId() {
  return (await savedState())?.profiles[0]?.id;
}

export async function readProfiles() {
  return locked(async () => {
    const previous = await savedState();
    const { state, migrated } = previous
      ? await refreshProfiles(previous)
      : { state: await refreshShared(await legacy()), migrated: true };
    if (migrated || JSON.stringify(previous) !== JSON.stringify(state))
      await project(state, previous, chrome.storage, migrated);
    return state;
  });
}

export async function recoverProfile(snapshotId: string) {
  return locked(async () => {
    const [state, snapshots] = await Promise.all([
      savedState(),
      readProfileRecovery(),
    ]);
    const entry = snapshots.find(({ id }) => id === snapshotId);
    if (!state || !entry) throw Error("This profile snapshot is unavailable.");
    const suffix = " (recovered)";
    const name = entry.profile.name.slice(0, 60 - suffix.length) + suffix;
    const next = {
      ...state,
      profiles: [
        ...state.profiles,
        {
          ...entry.profile,
          id: crypto.randomUUID(),
          name: newProfileName(state, name),
          shared: false,
        },
      ],
    };
    await chrome.storage.local.set({ [profileStateKey]: next });
    return next;
  });
}

export async function changeProfiles(
  change: (state: ProfileState) => ProfileState,
) {
  return locked(async () => {
    const previous = await savedState();
    const { state: baseline, migrated } = previous
      ? await refreshProfiles(previous)
      : { state: await refreshShared(await legacy()), migrated: true };
    const state = change(baseline);
    for (const profile of state.profiles) {
      const before = baseline.profiles.find(({ id }) => id === profile.id);
      if (
        (profile.shared || before?.shared) &&
        JSON.stringify(profile) !== JSON.stringify(before)
      )
        await publish(profile);
    }
    await project(state, previous, chrome.storage, migrated);
    return state;
  });
}

function targetProfile(state: ProfileState) {
  return state.override ?? state.enabled[0] ?? personalId;
}

export async function writeProfileTarget() {
  const state = await savedState();
  return state ? targetProfile(state) : undefined;
}

export async function writeSettings(
  area: Area,
  values: SettingValues,
  edit = editorProfile(),
  storage = chrome.storage,
) {
  await locked(async () => {
    const previous = await savedState(storage);
    const keys = Object.keys(values);
    if (!previous || !keys.some((key) => isProfileKey(area, key))) {
      await storage[area].set(values);
      return;
    }
    if (keys.some((key) => !isProfileKey(area, key)))
      throw Error("Mixed profile and device settings.");
    const target = profileForEditor(previous, edit ?? activeEditor);
    const index = previous.profiles.findIndex(
      (profile) => profile.id === target?.id,
    );
    const original = previous.profiles[index];
    if (!original) throw Error("This settings profile is unavailable.");
    const migrationNeeded =
      (await storage.local.get(coverageKey))[coverageKey] !== true;
    const { state, migrated } =
      original.shared || migrationNeeded
        ? await refreshProfiles(previous, storage)
        : { state: previous, migrated: false };
    const before = state.profiles[index] ?? original;
    const edits = Object.fromEntries(
      Object.entries(values).map(([key, value]) => [
        key,
        mergeSetting(key, before.values[key], value),
      ]),
    );
    const profile = { ...before, values: { ...before.values, ...edits } };
    if (
      JSON.stringify(profile) === JSON.stringify(before) &&
      state === previous
    )
      return;
    if (
      profile.shared &&
      JSON.stringify(shareableValues(profile.values)) !==
        JSON.stringify(shareableValues(before.values))
    )
      await publish(profile, storage);
    await project(
      { ...state, profiles: state.profiles.with(index, profile) },
      previous,
      storage,
      migrated,
    );
  });
}

export function registerSettingsProfiles() {
  function refresh({ daily = false, sync = true } = {}) {
    void locked(async () => {
      const before = await savedState();
      if (!before) return;
      if (daily) {
        try {
          if (!(await chrome.alarms.get(dailyProfileAlarm)))
            await chrome.alarms.create(dailyProfileAlarm, {
              periodInMinutes: dailyProfileMinutes,
            });
          await captureProfileRecovery(before.profiles, "daily");
        } catch {
          console.error(
            "Browser Mods: Could not save daily profile snapshots.",
          );
        }
      }
      if (!sync) return;
      const { state, migrated } = await refreshProfiles(before);
      if (migrated || JSON.stringify(state) !== JSON.stringify(before))
        await project(state, before, chrome.storage, migrated);
    }).catch(() => {
      console.error("Browser Mods: Could not refresh shared profiles.");
    });
  }
  chrome.runtime.onStartup.addListener(() => {
    refresh({ daily: true });
  });
  chrome.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === "update" || reason === "install") refresh({ daily: true });
  });
  chrome.alarms.onAlarm.addListener(({ name }) => {
    if (name === dailyProfileAlarm) refresh({ daily: true, sync: false });
  });
  chrome.storage.local.onChanged.addListener((changes) => {
    const activation = changes[profilesActiveKey];
    if (activation?.newValue === true && activation.oldValue !== true)
      refresh({ daily: true, sync: false });
  });
  chrome.storage.sync.onChanged.addListener((changes) => {
    if (Object.keys(changes).some((key) => key.startsWith(sharedProfilePrefix)))
      refresh();
  });
}

export async function hasProfiles(storage = chrome.storage) {
  return (
    (await storage.local.get(profilesActiveKey))[profilesActiveKey] === true
  );
}
