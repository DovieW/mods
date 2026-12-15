import {
  playbackRulesKey,
  playbackSettingsKey,
} from "../../contracts/playback-speed";
export const personalId = "personal";
export const profilesActiveKey = "mods.settingsProfiles.active.v1";
export const profileStateKey = "mods.settingsProfiles.v1";
export const sharedProfilePrefix = "mods.sharedProfile.v1.";
export const effectiveSyncPrefix = "mods.effectiveSync.v1.";
export const editorParameter = "settingsProfile";
export const activeEditor = "active";
export const webmcpMutePrefix = "mods.webmcp.muted.";
export const rdpPreferencesKey = "mods.rdp.preferences";
export const aiConversationBaseKey = "mods.aiProvider.conversationBase.v1";

const rdpPortableFields = new Set([
  "enabled",
  "autoDownload",
  "downloadAfterFlow",
  "pauseDownloadWhenInactive",
  "preferSecurityKey",
]);
const rdpDeviceFields = new Set([
  "portal",
  "policyOrigin",
  "autoSubmitF5",
  "nativeAutofill",
]);
export const extraPortableKeys = [
  "mods.pageObserver.youtube-autoplay",
  "mods.youtubeAutoplay.policy",
  "mods.pageObserver.webmcp",
  "mods.pageObserver.page-performance",
  "mods.chatgptScreenshot.desktop",
  "mods.chatgptScreenshot.terminal",
] as const;

export function isWebmcpMuteKey(key: string) {
  return (
    key.startsWith(webmcpMutePrefix) &&
    /^[a-z0-9.:[\]-]{1,253}$/i.test(key.slice(webmcpMutePrefix.length))
  );
}

export const maxEffectiveRules = 256;
export const newTabBackgroundKey = "mods.newTab.background.v1";
export const newTabLegacyKey = "new-tab-background";
const privateKeys = new Set([
  "mods.instantBookmark.folder.v1",
  aiConversationBaseKey,
]);

export function isDeviceSetting(key: string) {
  return privateKeys.has(key);
}

export type ProfileRank = { profilePriority?: number };

export function profileRank(raw: object): ProfileRank {
  const value = Reflect.get(raw, "profilePriority") as unknown;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? { profilePriority: value }
    : {};
}

export function compareProfileRank(left: ProfileRank, right: ProfileRank) {
  return (right.profilePriority ?? 0) - (left.profilePriority ?? 0);
}

export function ruleListLimit(list: unknown[], limit: number) {
  const first = list[0];
  return first &&
    typeof first === "object" &&
    profileRank(first).profilePriority
    ? maxEffectiveRules
    : limit;
}

export type SettingValues = Record<string, unknown>;
export type Profile = {
  id: string;
  name: string;
  shared: boolean;
  values: SettingValues;
};
export type ProfileState = {
  profiles: Profile[];
  enabled: string[];
  override: string | null;
};

// Only portable, user-authored configuration belongs in a profile. Runtime
// state, grants, device-specific references, and credentials have other owners.
const localKeys = new Set([
  ...extraPortableKeys,
  rdpPreferencesKey,
  "mods.urlRules.v1",
  "mods.pinRules.v1",
  "mods.pageRules.v1",
  "mods.pageRules.markLinks.v1",
  "mods.scriptExplanations.v1",
  "mods.linkRules.v1",
  "mods.linkRules.background.v1",
  playbackSettingsKey,
  playbackRulesKey,
  "mods.middleClickSearch.v1",
  "mods.selectionHighlight.v1",
  "mods.nativeDark.v1",
  "mods.autoDark.enabled",
  "mods.autoDark.appearance.v1",
  "mods.autoDark.siteStyles.v1",
  "mods.autoDark.forced",
  "mods.overlayTimes.v1",
  "mods.autoDark.excluded",
  "mods.chatgptActivity.v1",
  "mods.chatgptScreenshot.enabled",
  "mods.tabLoad.v1",
  "mods.copyRootDomain.v1",
  "mods.meeting.preferences",
  "mods.performance.trackTabs",
  "mods.performance.duration",
  "mods.bhSearch.v1",
  "mods.darkReaderMenu.v1",
  "mods.nativeDarkMenu.v1",
  "mods.darkAssistMenu.v1",
  "mods.meeting.menu",
  "mods.videoMenu.v1",
  newTabBackgroundKey,
]);
export function isProfileKey(area: "local" | "sync", key: string) {
  return area === "sync"
    ? key.startsWith("mods.ui.v1.") ||
        key.startsWith("tabSwitchingV1-") ||
        key === "mods.domainWarning.v1"
    : localKeys.has(key) || privateKeys.has(key) || isWebmcpMuteKey(key);
}
function profileValues(value: unknown): SettingValues {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      ([key]) => isProfileKey("local", key) || isProfileKey("sync", key),
    ),
  );
}
function rdpFields(value: unknown, fields: ReadonlySet<string>) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.entries(value).filter(([key]) => fields.has(key))
    : [];
}

function selectValues(values: SettingValues, device: boolean) {
  return Object.fromEntries(
    Object.entries(values).flatMap(([key, value]) => {
      if (key !== rdpPreferencesKey)
        return isDeviceSetting(key) === device ? [[key, value]] : [];
      const picked = rdpFields(
        value,
        device ? rdpDeviceFields : rdpPortableFields,
      );
      return picked.length ? [[key, Object.fromEntries(picked)]] : [];
    }),
  );
}

export const shareableValues = (values: SettingValues) =>
  selectValues(values, false);
export const deviceValues = (values: SettingValues) =>
  selectValues(values, true);

export function mergeDeviceValues(
  portable: SettingValues,
  device: SettingValues,
) {
  const values = { ...portable, ...device };
  if (rdpPreferencesKey in portable && rdpPreferencesKey in device)
    values[rdpPreferencesKey] = mergeSetting(
      rdpPreferencesKey,
      portable[rdpPreferencesKey],
      device[rdpPreferencesKey],
    );
  return values;
}

export function profileId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    (value === personalId ||
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value))
  );
}
export function readProfile(value: unknown): Profile | undefined {
  if (!value || typeof value !== "object") return;
  const entry = value as Partial<Profile>;
  if (
    !profileId(entry.id) ||
    typeof entry.name !== "string" ||
    !entry.name.trim() ||
    entry.name.length > 60 ||
    typeof entry.shared !== "boolean"
  )
    return;
  return {
    id: entry.id,
    name: entry.name,
    shared: entry.shared,
    values: profileValues(entry.values),
  };
}
export function readProfileState(value: unknown): ProfileState | undefined {
  if (!value || typeof value !== "object") return;
  const stored = value as Partial<ProfileState>;
  if (!Array.isArray(stored.profiles) || !Array.isArray(stored.enabled)) return;
  const profiles = new Map<string, Profile>();
  for (const raw of stored.profiles as unknown[]) {
    const profile = readProfile(raw);
    if (profile) profiles.set(profile.id, profile);
  }
  if (!profiles.size) return;
  const enabled = [
    ...new Set(
      (stored.enabled as unknown[]).filter(
        (id): id is string => profileId(id) && profiles.has(id),
      ),
    ),
  ];
  return {
    profiles: [...profiles.values()],
    enabled,
    override:
      stored.override && enabled.includes(stored.override)
        ? stored.override
        : null,
  };
}

const additive = new Set([
  playbackRulesKey,
  "mods.urlRules.v1",
  "mods.pinRules.v1",
  "mods.pageRules.v1",
  "mods.linkRules.v1",
]);
export function isRuleList(key: string) {
  return additive.has(key);
}

const mergedObjects = new Set([
  rdpPreferencesKey,
  "mods.linkRules.background.v1",
  "mods.middleClickSearch.v1",
  "mods.tabLoad.v1",
  "mods.meeting.preferences",
  "mods.domainWarning.v1",
]);
export function mergeSetting(key: string, lower: unknown, upper: unknown) {
  if (
    !mergedObjects.has(key) ||
    !lower ||
    typeof lower !== "object" ||
    !upper ||
    typeof upper !== "object"
  )
    return upper;
  return { ...lower, ...upper };
}

function activeProfiles(state: ProfileState) {
  const enabled = state.override
    ? [state.override, ...state.enabled.filter((id) => id !== state.override)]
    : state.enabled;
  const profiles = new Map(
    state.profiles.map((profile) => [profile.id, profile]),
  );
  return enabled.flatMap((id) => profiles.get(id) ?? []);
}

export function resolveProfiles(state: ProfileState) {
  const ordered = activeProfiles(state);
  const values: SettingValues = {};
  const sources: Record<string, string[]> = {};
  for (const [index, profile] of ordered.entries()) {
    for (const [key, value] of Object.entries(profile.values)) {
      if (additive.has(key) && Array.isArray(value)) {
        const previous = Array.isArray(values[key])
          ? (values[key] as unknown[])
          : [];
        const list = (value as unknown[]).flatMap((item) => {
          if (!item || typeof item !== "object") return [];
          return [{ ...item, profilePriority: ordered.length - index }];
        });
        values[key] = [...previous, ...list];
        (sources[key] ??= []).push(profile.name);
      } else if (
        mergedObjects.has(key) &&
        value &&
        typeof value === "object" &&
        !Array.isArray(value)
      ) {
        const before = values[key];
        if (key === rdpPreferencesKey) {
          const device = rdpFields(before, rdpDeviceFields);
          values[key] = Object.fromEntries([
            ...rdpFields(value, rdpPortableFields),
            ...rdpFields(before, rdpPortableFields),
            ...(device.length ? device : rdpFields(value, rdpDeviceFields)),
          ]);
        } else values[key] = mergeSetting(key, value, before ?? value);
        (sources[key] ??= []).push(profile.name);
      } else if (!Object.hasOwn(values, key)) {
        values[key] = value;
        sources[key] = [profile.name];
      }
    }
  }
  return { values, sources };
}

export function initialProfiles(
  id: string,
  values: SettingValues,
): ProfileState {
  return {
    profiles: [{ id, name: "Personal", shared: false, values }],
    enabled: [id],
    override: id,
  };
}

export function newProfileName(state: ProfileState, requested: string) {
  const active = new Set(
    state.profiles.map((profile) => profile.name.toLowerCase()),
  );
  if (!active.has(requested.toLowerCase())) return requested;
  for (let index = 2; index <= state.profiles.length + 1; index++) {
    const suffix = ` (${index})`;
    const name = requested.slice(0, 60 - suffix.length) + suffix;
    if (!active.has(name.toLowerCase())) return name;
  }
  throw Error("A unique profile name could not be found.");
}

export function equalProfileSettings(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left))
    return (
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value: unknown, index) =>
        equalProfileSettings(value, right[index]),
      )
    );
  if (
    !left ||
    !right ||
    typeof left !== "object" ||
    typeof right !== "object" ||
    Array.isArray(right)
  )
    return false;
  const entries = Object.entries(left);
  const other = right as SettingValues;
  return (
    entries.length === Object.keys(other).length &&
    entries.every(
      ([key, value]) =>
        Object.hasOwn(other, key) && equalProfileSettings(value, other[key]),
    )
  );
}
