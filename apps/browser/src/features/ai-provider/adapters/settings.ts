import { readTextChoice, desktopTextPrefix } from "./desktop-text";
import {
  aiConversationBaseKey,
  personalId,
  profileStateKey,
} from "../../../core/settings-profiles/model";
import { sha256 } from "../../../platform/crypto/sha256";
import { aiDataTransaction } from "../../../platform/storage/ai-data";
import {
  defaults,
  aiProviderSettingsKey,
  parseAiProviderSettings,
  parseProviderBase,
  readModelCatalog,
  rememberModelList,
  type AiProviderSettings,
} from "../domain/settings";
import {
  legacySettingsProfileId,
  readEditingProfile,
  readSettings,
  writeSettings,
} from "../../../platform/storage/settings-profiles";

const encoder = new TextEncoder();
const prefix = "mods.scriptExplanationKey.";
async function readProfileSettings() {
  const profile = await readEditingProfile();
  const values =
    profile?.values ??
    (await readSettings("local", [
      aiProviderSettingsKey,
      aiConversationBaseKey,
    ]));
  let settings: AiProviderSettings = defaults;
  try {
    settings = parseAiProviderSettings(values[aiProviderSettingsKey]);
    const override = values[aiConversationBaseKey] as
      { providerBase?: unknown; base?: unknown } | undefined;
    if (
      settings.provider === "custom" &&
      override?.providerBase === settings.base &&
      typeof override.base === "string"
    ) {
      settings = {
        ...settings,
        conversationBase: parseProviderBase(
          override.base,
          "Conversations base URL",
        ),
      };
    }
  } catch {
    /* Recover via the settings form. */
  }
  const active = {
    id: profile?.id ?? personalId,
    shared: profile?.shared ?? false,
    settings,
  };
  return { active, raw: values[aiProviderSettingsKey] };
}

export async function readAiProviderProfile() {
  return (await readProfileSettings()).active;
}

export async function readExplanationProfile() {
  const profile = await readAiProviderProfile();
  const desktop = await readTextChoice(profile.id);
  return desktop ? { ...profile, desktop } : profile;
}

export async function readAiProviderPreferences() {
  const { active, raw } = await readProfileSettings();
  return {
    ...active,
    catalog: rememberModelList(catalogFrom(raw), active.settings),
  };
}

function catalogFrom(raw: unknown) {
  return raw && typeof raw === "object" && "modelCatalog" in raw
    ? readModelCatalog(raw.modelCatalog)
    : {};
}

export async function saveAiProviderSettings(
  id: string,
  settings: AiProviderSettings,
) {
  const provider = parseAiProviderSettings(settings);
  const override = settings.conversationBase?.trim();
  await navigator.locks.request("mods.aiProvider.save." + id, async () => {
    const values = await readSettings("local", aiProviderSettingsKey, id);
    const raw = values[aiProviderSettingsKey];
    let catalog = catalogFrom(raw);
    try {
      catalog = rememberModelList(catalog, parseAiProviderSettings(raw));
    } catch {
      // Replace invalid legacy settings without losing other saved model lists.
    }
    await writeSettings(
      "local",
      {
        [aiProviderSettingsKey]: {
          ...provider,
          modelCatalog: rememberModelList(catalog, provider),
        },
        [aiConversationBaseKey]:
          provider.provider === "custom" && override
            ? {
                providerBase: provider.base,
                base: parseProviderBase(override, "Conversations base URL"),
              }
            : null,
      },
      id,
    );
  });
}

async function legacySlot(profile: string, settings: AiProviderSettings) {
  if (profile !== personalId && profile === (await legacySettingsProfileId()))
    return slot(personalId, settings);
}

async function readDeviceKey(id: string) {
  const value: unknown = await aiDataTransaction("keys", "readonly", (table) =>
    table.get(id),
  );
  return typeof value === "string" ? value : "";
}

async function slot(profile: string, settings: AiProviderSettings) {
  return (
    prefix +
    (await sha256(JSON.stringify([profile, settings.provider, settings.base])))
  );
}

type Envelope = { cipher: string; salt: string; iv: string };
function envelope(value: unknown): Envelope | undefined {
  if (!value || typeof value !== "object") return;
  const { cipher, salt, iv } = value as Partial<Envelope>;
  if (
    typeof cipher === "string" &&
    /^[\w+/=]{24,4096}$/.test(cipher) &&
    typeof salt === "string" &&
    /^[\w+/=]{24}$/.test(salt) &&
    typeof iv === "string" &&
    /^[\w+/=]{16}$/.test(iv)
  )
    return { cipher, salt, iv };
}
const decode = (value: string) =>
  Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
const encode = (value: Uint8Array) => btoa(String.fromCharCode(...value));
async function derive(passphrase: string, salt: Uint8Array<ArrayBuffer>) {
  const secret = await crypto.subtle.importKey(
    "raw",
    encoder.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 600000, hash: "SHA-256" },
    secret,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function readProviderKey(
  profile: string,
  settings: AiProviderSettings,
) {
  const id = await slot(profile, settings);
  const remote = envelope((await chrome.storage.sync.get(id))[id]);
  if (remote) {
    const unlocked = (await chrome.storage.session.get(id))[id] as
      { version?: unknown; key?: unknown } | undefined;
    const key =
      unlocked?.version === remote.cipher && typeof unlocked.key === "string"
        ? unlocked.key
        : "";
    return { key, synced: true };
  }
  let key = await readDeviceKey(id);
  if (!key) {
    // The first Settings Profile owns the device credentials saved before it existed.
    const legacy = await legacySlot(profile, settings);
    if (legacy) key = await readDeviceKey(legacy);
  }
  return { key, synced: false };
}

export async function saveProviderKey(
  profile: string,
  settings: AiProviderSettings,
  key: string,
  passphrase?: string,
) {
  if (!key || key.length > 1024 || /\s/.test(key))
    throw Error("Enter a valid API key.");
  const id = await slot(profile, settings);
  await navigator.locks.request(id, async () => {
    const legacy = await legacySlot(profile, settings);
    if (passphrase !== undefined) {
      if (passphrase.length < 12)
        throw Error("Use a sync passphrase with at least 12 characters.");
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const encrypted = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: encoder.encode(id) },
        await derive(passphrase, salt),
        encoder.encode(key),
      );
      const cipher = encode(new Uint8Array(encrypted));
      await chrome.storage.sync.set({
        [id]: { cipher, salt: encode(salt), iv: encode(iv) },
      });
      await chrome.storage.session.set({ [id]: { version: cipher, key } });
      await aiDataTransaction("keys", "readwrite", (table) => {
        if (legacy) table.delete(legacy);
        return table.delete(id);
      });
    } else {
      await aiDataTransaction("keys", "readwrite", (table) => {
        if (legacy) table.delete(legacy);
        return table.put(key, id);
      });
      await chrome.storage.sync.remove(id);
      await chrome.storage.session.remove(id);
    }
  });
}

export async function unlockProviderKey(
  profile: string,
  settings: AiProviderSettings,
  passphrase: string,
) {
  const id = await slot(profile, settings);
  const remote = envelope((await chrome.storage.sync.get(id))[id]);
  if (!remote) throw Error("There is no synced key for this provider.");
  const { cipher, salt, iv } = remote;
  const key = await crypto.subtle
    .decrypt(
      { name: "AES-GCM", iv: decode(iv), additionalData: encoder.encode(id) },
      await derive(passphrase, decode(salt)),
      decode(cipher),
    )
    .catch(() => {
      throw Error("The passphrase couldn’t unlock the synced key.");
    });
  await chrome.storage.session.set({
    [id]: { version: cipher, key: new TextDecoder().decode(key) },
  });
}
export async function removeProviderKey(
  profile: string,
  settings: AiProviderSettings,
) {
  const id = await slot(profile, settings);
  await navigator.locks.request(id, async () => {
    const legacy = await legacySlot(profile, settings);
    await aiDataTransaction("keys", "readwrite", (table) => {
      if (legacy) table.delete(legacy);
      return table.delete(id);
    });
    await chrome.storage.sync.remove(id);
    await chrome.storage.session.remove(id);
  });
}

export function watchAiProviderProfile(refresh: () => void) {
  const changed = (changes: Record<string, chrome.storage.StorageChange>) => {
    if (
      aiProviderSettingsKey in changes ||
      aiConversationBaseKey in changes ||
      Object.keys(changes).some((key) => key.startsWith(desktopTextPrefix)) ||
      profileStateKey in changes
    )
      refresh();
  };
  chrome.storage.local.onChanged.addListener(changed);
  return () => {
    chrome.storage.local.onChanged.removeListener(changed);
  };
}
