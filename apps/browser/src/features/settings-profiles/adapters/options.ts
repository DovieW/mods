import {
  editorParameter,
  newProfileName,
  profileStateKey,
  readProfile,
  shareableValues,
  type Profile,
  resolveProfiles,
  type ProfileState,
} from "../../../core/settings-profiles/model";
import { profileRecoveryKey } from "../../../core/settings-profiles/recovery";
import { readProfileRecovery } from "../../../platform/storage/settings-profile-recovery";
import {
  changeProfiles,
  readEditingProfile,
  readProfiles,
  recoverProfile,
} from "../../../platform/storage/settings-profiles";

function updateProfile(
  state: ProfileState,
  id: string,
  change: Partial<Pick<ProfileState["profiles"][number], "name" | "shared">>,
) {
  if (!state.profiles.some((profile) => profile.id === id))
    throw Error("This profile is unavailable.");
  return {
    ...state,
    profiles: state.profiles.map((profile) =>
      profile.id === id ? { ...profile, ...change } : profile,
    ),
  };
}

const profileFile = "browser-mods-settings-profile";
const maxProfileFileBytes = 2 * 1024 * 1024;

export const profileOptions = {
  read: readProfiles,
  context: readEditingProfile,
  snapshots: readProfileRecovery,
  recover: recoverProfile,
  watchSnapshots(refresh: () => void) {
    const listener = (
      changes: Record<string, chrome.storage.StorageChange>,
    ) => {
      if (profileRecoveryKey in changes) refresh();
    };
    chrome.storage.local.onChanged.addListener(listener);
    return () => {
      chrome.storage.local.onChanged.removeListener(listener);
    };
  },
  watch(refresh: () => void) {
    const listener = (
      changes: Record<string, chrome.storage.StorageChange>,
    ) => {
      if (profileStateKey in changes) refresh();
    };
    chrome.storage.local.onChanged.addListener(listener);
    return () => {
      chrome.storage.local.onChanged.removeListener(listener);
    };
  },
  create(raw: string) {
    const name = raw.trim();
    if (!name || name.length > 60)
      throw Error("Enter a profile name of up to 60 characters.");
    return changeProfiles((state) => {
      if (
        state.profiles.some(
          (profile) => profile.name.toLowerCase() === name.toLowerCase(),
        )
      )
        throw Error("A profile already has this name.");
      return {
        ...state,
        profiles: [
          ...state.profiles,
          { id: crypto.randomUUID(), name, shared: false, values: {} },
        ],
      };
    });
  },
  toggle(id: string, enabled: boolean) {
    return changeProfiles((state) => {
      if (!state.profiles.some((profile) => profile.id === id)) return state;
      return {
        ...state,
        enabled: enabled
          ? [...new Set([...state.enabled, id])]
          : state.enabled.filter((value) => value !== id),
        override: !enabled && state.override === id ? null : state.override,
      };
    });
  },
  override(id: string | null) {
    return changeProfiles((state) => ({
      ...state,
      override: id && state.enabled.includes(id) ? id : null,
    }));
  },
  applyHere(id: string) {
    return changeProfiles((state) => {
      if (!state.profiles.some((profile) => profile.id === id)) return state;
      return {
        ...state,
        enabled: [...new Set([...state.enabled, id])],
        override: id,
      };
    });
  },
  move(id: string, offset: -1 | 1) {
    return changeProfiles((state) => {
      const place = state.enabled.indexOf(id);
      const target = place + offset;
      const other = state.enabled[target];
      if (place < 0 || !other) return state;
      const enabled = [...state.enabled];
      enabled[place] = other;
      enabled[target] = id;
      return { ...state, enabled };
    });
  },
  share: (id: string, shared: boolean) =>
    changeProfiles((state) => updateProfile(state, id, { shared })),
  export(profile: Profile) {
    const values = shareableValues(profile.values);
    const url = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify(
            { format: profileFile, version: 1, name: profile.name, values },
            null,
            2,
          ),
        ],
        { type: "application/json" },
      ),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download =
      (profile.name.replace(/[^a-z0-9 _-]/gi, "").trim() || "browser-mods") +
      "-profile.json";
    link.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  },
  async import(file: File) {
    if (file.size > maxProfileFileBytes)
      throw Error("Choose a profile file smaller than 2 MB.");
    const raw: unknown = JSON.parse(await file.text());
    if (
      !raw ||
      typeof raw !== "object" ||
      !("format" in raw) ||
      raw.format !== profileFile ||
      !("version" in raw) ||
      raw.version !== 1 ||
      !("values" in raw) ||
      !raw.values ||
      typeof raw.values !== "object" ||
      Array.isArray(raw.values)
    )
      throw Error("Choose a Browser Mods settings profile file.");
    const entry = readProfile({
      ...raw,
      id: crypto.randomUUID(),
      shared: false,
    });
    if (!entry) throw Error("The profile file has an invalid name.");
    return changeProfiles((state) => ({
      ...state,
      profiles: [
        ...state.profiles,
        {
          ...entry,
          name: newProfileName(state, entry.name.trim()),
          values: shareableValues(entry.values),
        },
      ],
    }));
  },
  url(id: string) {
    const target = new URL(location.href);
    target.searchParams.set(editorParameter, id);
    target.hash = encodeURIComponent("Tab switching");
    return target.href;
  },
};

export function profileSources(state: ProfileState) {
  return Object.entries(resolveProfiles(state).sources).map(([key, names]) => ({
    key,
    label:
      (
        {
          "mods.urlRules.v1": "URL rules",
          "mods.pinRules.v1": "Pin rules",
          "mods.pageRules.v1": "Page rules",
          "mods.linkRules.v1": "Link opening rules",
          "mods.linkRules.background.v1": "Background tab options",
          "mods.ui.v1.popupItems": "Toolbar popup items",
          "mods.ui.v1.popupModes": "Toolbar popup presentation",
          "mods.ui.v1.placement": "Command palette placement",
        } as Record<string, string>
      )[key] ??
      key
        .replace(/^mods\.(?:ui\.v1\.)?|^tabSwitchingV1-/, "")
        .replace(/\.v1$/, "")
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replaceAll(".", " ")
        .replace(/^./, (char) => char.toUpperCase()),
    names,
  }));
}
