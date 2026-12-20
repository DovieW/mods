import { aiDataTransaction } from "../../../platform/storage/ai-data";
import { aiPermission, aiRequest } from "../../../platform/chrome/ai-helper";
import { providerStatus, readTextChoice, saveTextChoice } from "./desktop-text";
import {
  acceptedRecord,
  checkDate,
  deviceStatus,
  encryptedSettings,
  type PreferenceRecord,
} from "../domain/portable";

import {
  encode,
  decode,
  derive,
  publicId,
  openPreferences,
  openPublished,
} from "./portable-crypto";
const keySlot = (id: string) => "desktop-preferences.key.v1." + id;
const storageSlot = (id: string) => "mods.device.suggestions." + id;
async function localKey(profile: string, create = false) {
  const slot = keySlot(profile);
  const saved = await aiDataTransaction<unknown>("keys", "readonly", (table) =>
    table.get(slot),
  );
  let keys: CryptoKeyPair;
  if (saved === undefined && create) {
    keys = await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    );
    await aiDataTransaction("keys", "readwrite", (table) =>
      table.add(keys, slot),
    );
  } else {
    if (
      !saved ||
      typeof saved !== "object" ||
      !("privateKey" in saved) ||
      !("publicKey" in saved) ||
      !(saved.privateKey instanceof CryptoKey) ||
      saved.privateKey.extractable ||
      !(saved.publicKey instanceof CryptoKey)
    )
      throw Error("Check the local connection first.");
    keys = { privateKey: saved.privateKey, publicKey: saved.publicKey };
  }
  const point = await crypto.subtle.exportKey("raw", keys.publicKey);
  return {
    device: await publicId(point),
    public_key: encode(new Uint8Array(point)),
    privateKey: keys.privateKey,
  };
}

async function connection(
  keys: { privateKey: CryptoKey; device: string },
  value: unknown,
) {
  const reply = encryptedSettings.parse(value);
  if (reply.device_id !== keys.device) throw Error("Profile changed.");
  const peer = await crypto.subtle.importKey(
    "raw",
    decode(reply.public_key),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const shared = await crypto.subtle.deriveBits(
    { name: "ECDH", public: peer },
    keys.privateKey,
    256,
  );
  const key = await derive(shared, keys.device, "mods/browser/v1");
  return { key, reply };
}

export function desktopRoutines(profile: string) {
  return navigator.locks.request(keySlot(profile), async () => {
    await access();
    const keys = await localKey(profile);
    const value = await aiRequest({
      protocol: 1,
      action: "mods-routines",
      public_key: keys.public_key,
    });
    const { key, reply } = await connection(keys, value);
    const now = clock();
    if (
      reply.envelope.expires_at <= now ||
      reply.envelope.expires_at > now + 86400
    )
      throw Error("Expired delivery.");
    return openPublished(key, keys.device, reply.envelope, "routines");
  });
}

async function openDesktopReply(
  keys: { privateKey: CryptoKey; device: string },
  value: unknown,
  now: number,
  previous: number,
) {
  const { key, reply } = await connection(keys, value);
  const record = await openPreferences(
    key,
    keys.device,
    reply.envelope,
    now,
    previous,
  );
  return { device: keys.device, record, expires: reply.envelope.expires_at };
}

const clock = () => Math.floor(Date.now() / 1000);
async function access() {
  if (
    chrome.extension.inIncognitoContext ||
    !(await chrome.permissions.contains(aiPermission))
  )
    throw Error("Desktop access is unavailable.");
}

export async function localSettings(profile: string) {
  const slot = storageSlot(profile);
  const record: unknown = (await chrome.storage.local.get(slot))[slot];
  return {
    text: await readTextChoice(profile),
    accepted: record === undefined ? undefined : acceptedRecord.parse(record),
  };
}

export async function checkDesktop(profile: string) {
  if (
    chrome.extension.inIncognitoContext ||
    !(await chrome.permissions.request(aiPermission))
  )
    throw Error("Desktop access was declined.");
  return navigator.locks.request(keySlot(profile), async () => {
    const keys = await localKey(profile, true);
    const [device, provider] = await Promise.all([
      aiRequest({
        protocol: 1,
        action: "mods-device-status",
        public_key: keys.public_key,
      })
        .then((value) => deviceStatus.parse(value))
        .catch(() => undefined),
      aiRequest({ protocol: 1, action: "mods-provider-status", choices: true })
        .catch(() => aiRequest({ protocol: 1, action: "mods-provider-status" }))
        .then((value) => providerStatus.parse(value))
        .catch(() => undefined),
    ]);
    if (device && device.device_id !== keys.device)
      throw Error("Profile identity mismatch.");
    return { id: keys.device, scopes: device?.scopes, provider };
  });
}

export function previewSettings(profile: string) {
  return navigator.locks.request(keySlot(profile), async () => {
    await access();
    const keys = await localKey(profile);
    const previous = await localSettings(profile);
    const result = await aiRequest({
      protocol: 1,
      action: "mods-preferences",
      public_key: keys.public_key,
    });
    return openDesktopReply(
      keys,
      result,
      clock(),
      previous.accepted?.record.created_at ?? 0,
    );
  });
}

export function acceptSettings(
  profile: string,
  review: { device: string; record: PreferenceRecord; expires: number },
) {
  return navigator.locks.request(keySlot(profile), async () => {
    await access();
    const keys = await localKey(profile);
    const current = deviceStatus.parse(
      await aiRequest({
        protocol: 1,
        action: "mods-device-status",
        public_key: keys.public_key,
      }),
    );
    const previous = await localSettings(profile);
    if (
      keys.device !== review.device ||
      current.device_id !== keys.device ||
      !Object.keys(review.record.settings).every((key) =>
        current.scopes.some((scope) => scope === key),
      )
    )
      throw Error("Check the current Desktop permissions.");
    checkDate(
      review.record,
      review.expires,
      clock(),
      previous.accepted?.record.created_at ?? 0,
    );
    const value = acceptedRecord.parse({
      device: keys.device,
      record: review.record,
    });
    await chrome.storage.local.set({ [storageSlot(profile)]: value });
  });
}

export function forgetDesktop(profile: string) {
  return navigator.locks.request(keySlot(profile), async () => {
    await saveTextChoice(profile);
    await chrome.storage.local.remove(storageSlot(profile));
    await aiDataTransaction("keys", "readwrite", (table) =>
      table.delete(keySlot(profile)),
    );
  });
}
