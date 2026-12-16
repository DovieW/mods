import { z } from "zod";
import {
  assistantBase,
  efforts,
  type AiProviderProfile,
} from "../../ai-provider/public";
import { sha256 } from "../../../platform/crypto/sha256";
import type { ScopeMode } from "./scope";

const chat = z.object({
  id: z.string().min(1).max(256),
  title: z.string().min(1).max(100),
  updated: z.number(),
});
export type Chat = z.infer<typeof chat>;
const transcript = z.array(
  z.object({
    role: z.enum(["user", "assistant"]),
    text: z.string(),
  }),
);
const localChat = z.object({ chat, messages: transcript });
export type Transcript = z.infer<typeof transcript>;
export const isLocalChat = (id: string) => id.startsWith("local-");
const serviceTier = z.enum([
  "inherit",
  "default",
  "flex",
  "priority",
  "ultrafast",
]);
export type AssistantServiceTier = z.infer<typeof serviceTier>;
const reasoningEffort = z.enum(["inherit", ...efforts]);
export type AssistantReasoningEffort = z.infer<typeof reasoningEffort>;

function readReasoningEffort(value: unknown): AssistantReasoningEffort {
  const parsed = reasoningEffort.safeParse(value);
  return parsed.success ? parsed.data : "inherit";
}

function readServiceTier(value: unknown): AssistantServiceTier {
  const parsed = serviceTier.safeParse(value);
  return parsed.success ? parsed.data : "inherit";
}

export async function chatStore(
  profile: AiProviderProfile,
  meetingId?: string,
) {
  const provider = await sha256(
    JSON.stringify([
      profile.id,
      ...(meetingId ? [meetingId] : []),
      profile.settings.provider,
      assistantBase(profile.settings),
    ]),
  );
  const indexKey = "mods.assistant.chats." + provider;
  const localPrefix = "mods.assistant.transcript." + provider + ".";
  const localKey = (id: string) => localPrefix + id;
  function localEntries(values: Record<string, unknown>) {
    return Object.entries(values).flatMap(([key, value]) => {
      if (!key.startsWith(localPrefix)) return [];
      const parsed = localChat.safeParse(value);
      return parsed.success &&
        key === localKey(parsed.data.chat.id) &&
        isLocalChat(parsed.data.chat.id)
        ? [parsed.data]
        : [];
    });
  }
  async function readTranscript(id: string) {
    const key = localKey(id);
    const values = await Promise.all([
      chrome.storage.sync.get(key),
      chrome.storage.local.get(key),
    ]);
    return (
      values
        .flatMap(localEntries)
        .sort((a, b) => b.chat.updated - a.chat.updated)[0]?.messages ?? []
    );
  }
  async function saveTranscript(
    chat: Chat,
    messages: Transcript,
    meeting = false,
  ) {
    const key = localKey(chat.id);
    const localOnly = "mods.assistant.onDevice." + chat.id;
    if (
      meetingId ||
      meeting ||
      (await chrome.storage.local.get(localOnly))[localOnly]
    ) {
      await chrome.storage.local.set({
        [localOnly]: true,
        [key]: { chat, messages },
      });
      await chrome.storage.sync.remove(key);
      return true;
    }
    const encoder = new TextEncoder();
    const recent = messages.slice(-20).map((message) => ({
      ...message,
      text: message.text.slice(0, 3000),
    }));
    while (
      encoder.encode(key + JSON.stringify({ chat, messages: recent })).length >
      7800
    ) {
      const longest = recent.at(-1);
      if (recent.length > 2) recent.shift();
      else if (longest && longest.text.length > 500)
        longest.text = longest.text.slice(
          0,
          Math.floor(longest.text.length / 2),
        );
      else if (recent[0]) recent[0].text = recent[0].text.slice(0, 500);
    }
    try {
      await chrome.storage.sync.set({ [key]: { chat, messages: recent } });
      await chrome.storage.local.remove(key);
      return true;
    } catch {
      await chrome.storage.local.set({ [key]: { chat, messages } });
      return false;
    }
  }
  const modeKey = "mods.assistant.mode." + profile.id;
  const modelKey =
    "mods.assistant.model." +
    (await sha256(
      JSON.stringify([
        profile.id,
        profile.settings.provider,
        profile.settings.base,
      ]),
    ));
  function readModel(value: unknown) {
    return typeof value === "string" && profile.settings.models.includes(value)
      ? value
      : null;
  }
  const tierKey = "mods.assistant.serviceTier." + profile.id;
  const effortKey = "mods.assistant.reasoningEffort." + profile.id;
  const permissionKey = "mods.assistant.permissionMode." + profile.id;
  const compatibilityKey = "mods.assistant.provider." + provider;
  async function listRemote() {
    const raw: unknown = (await chrome.storage.local.get(indexKey))[indexKey];
    return Array.isArray(raw)
      ? raw
          .flatMap((item: unknown) => {
            const value = chat.safeParse(item);
            return value.success ? [value.data] : [];
          })
          .sort((a, b) => b.updated - a.updated)
      : [];
  }
  async function update(id: string, next?: Chat) {
    await navigator.locks.request(indexKey, async () => {
      const remaining = (await listRemote()).filter((item) => item.id !== id);
      await chrome.storage.local.set({
        [indexKey]: next ? [next, ...remaining] : remaining,
      });
    });
  }
  return {
    async list() {
      const local: Partial<Pick<chrome.storage.StorageArea, "getKeys">> =
        chrome.storage.local;
      const [remote, sync, device] = await Promise.all([
        profile.settings.localChats ? [] : listRemote(),
        chrome.storage.sync.get(null),
        chrome.storage.local.get(
          (await local.getKeys?.())?.filter((key) =>
            key.startsWith(localPrefix),
          ) ?? null,
        ),
      ]);
      const chats = [
        ...remote,
        ...localEntries(sync).map((entry) => entry.chat),
        ...localEntries(device).map((entry) => entry.chat),
      ].sort((a, b) => b.updated - a.updated);
      return [
        ...new Map(chats.reverse().map((item) => [item.id, item])).values(),
      ].reverse();
    },
    readTranscript,
    saveTranscript,
    async removeTranscript(id: string) {
      const key = localKey(id);
      await chrome.storage.sync.remove(key);
      await chrome.storage.local.remove([key, "mods.assistant.onDevice." + id]);
    },
    update,
    async compatibilityWasChecked(fingerprint: string) {
      return (
        (await chrome.storage.session.get(compatibilityKey))[
          compatibilityKey
        ] === fingerprint
      );
    },
    rememberCompatibility: (fingerprint: string) =>
      chrome.storage.session.set({ [compatibilityKey]: fingerprint }),
    async preferences(): Promise<{
      mode: ScopeMode;
      tier: AssistantServiceTier;
      effort: AssistantReasoningEffort;
      model: string | null;
      permissionMode: "manual" | "full";
    }> {
      const values = await chrome.storage.local.get([
        modeKey,
        tierKey,
        effortKey,
        modelKey,
        permissionKey,
      ]);
      return {
        mode: values[modeKey] === "all" ? "all" : "tab",
        tier: readServiceTier(values[tierKey]),
        effort: readReasoningEffort(values[effortKey]),
        model: readModel(values[modelKey]),
        permissionMode: values[permissionKey] === "full" ? "full" : "manual",
      };
    },
    saveMode: (mode: ScopeMode) =>
      chrome.storage.local.set({ [modeKey]: mode }),
    savePermissionMode: (mode: "manual" | "full") =>
      chrome.storage.local.set({ [permissionKey]: mode }),
    async saveServiceTier(value: string) {
      const tier = serviceTier.parse(value);
      if (tier === "inherit") await chrome.storage.local.remove(tierKey);
      else await chrome.storage.local.set({ [tierKey]: tier });
    },
    async saveModel(model: string | null) {
      if (model === null) await chrome.storage.local.remove(modelKey);
      else if (readModel(model) !== null)
        await chrome.storage.local.set({ [modelKey]: model });
    },
    watchModel(change: (model: string | null) => void) {
      function changed(changes: Record<string, chrome.storage.StorageChange>) {
        if (modelKey in changes) change(readModel(changes[modelKey]?.newValue));
      }
      chrome.storage.local.onChanged.addListener(changed);
      return () => {
        chrome.storage.local.onChanged.removeListener(changed);
      };
    },
    async saveReasoningEffort(value: string) {
      const effort = reasoningEffort.parse(value);
      if (effort === "inherit") await chrome.storage.local.remove(effortKey);
      else await chrome.storage.local.set({ [effortKey]: effort });
    },
    watchGenerationPreferences(change: {
      tier: (tier: AssistantServiceTier) => void;
      effort: (effort: AssistantReasoningEffort) => void;
    }) {
      function changed(changes: Record<string, chrome.storage.StorageChange>) {
        if (tierKey in changes)
          change.tier(readServiceTier(changes[tierKey]?.newValue));
        if (effortKey in changes)
          change.effort(readReasoningEffort(changes[effortKey]?.newValue));
      }
      chrome.storage.local.onChanged.addListener(changed);
      return () => {
        chrome.storage.local.onChanged.removeListener(changed);
      };
    },
  };
}

export function withConversation<T>(id: string, run: () => Promise<T>) {
  return navigator.locks.request(
    "mods.assistant.turn." + id,
    { ifAvailable: true },
    (lock) => {
      if (!lock) throw Error("This chat is in use in another window.");
      return run();
    },
  );
}
