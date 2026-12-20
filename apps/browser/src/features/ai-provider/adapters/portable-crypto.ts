import {
  checkDate,
  deviceId,
  envelope,
  preferenceRecord,
} from "../domain/portable";
const utf8 = new TextEncoder();
export function encode(bytes: Uint8Array) {
  // The input here is a P-256 public point or a single chunk of ciphertext.
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
export function decode(value: string) {
  const raw = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = Uint8Array.from(raw, (char) => char.charCodeAt(0));
  if (encode(bytes) !== value) throw Error("Noncanonical data.");
  return bytes;
}

function uuidBytes(id: string) {
  const digits = deviceId.parse(id).replaceAll("-", "");
  return Uint8Array.from({ length: 16 }, (_, index) =>
    Number.parseInt(digits.slice(2 * index, 2 * index + 2), 16),
  );
}

export async function derive(secret: ArrayBuffer, id: string, purpose: string) {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, [
    "deriveBits",
  ]);
  return crypto.subtle.deriveBits(
    {
      name: "HKDF",
      salt: uuidBytes(id),
      hash: "SHA-256",
      info: utf8.encode(purpose),
    },
    key,
    256,
  );
}

export async function publicId(point: ArrayBuffer) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", point));
  digest[6] = ((digest[6] ?? 0) & 15) | 64;
  digest[8] = ((digest[8] ?? 0) & 63) | 128;
  const hex = Array.from(digest.slice(0, 16), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

export async function openPublished(
  key: ArrayBuffer,
  device: string,
  value: unknown,
  channel: "preferences" | "routines",
) {
  const domain = "mods/" + channel + "/v1";
  const data = envelope.parse(value);
  const ciphertext = decode(data.ciphertext);
  if (ciphertext.length > 65536) throw Error("Oversized reply.");
  const derived = await derive(key, data.id, domain + "/payload");
  const secret = await crypto.subtle.importKey(
    "raw",
    derived,
    "AES-GCM",
    false,
    ["decrypt"],
  );
  const aad = [
    domain,
    deviceId.parse(device),
    data.id,
    String(data.expires_at),
  ].join("\n");
  const clear = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: new Uint8Array(12),
      additionalData: utf8.encode(aad),
    },
    secret,
    ciphertext,
  );
  return new TextDecoder("utf-8", { fatal: true }).decode(clear);
}

export async function openPreferences(
  key: ArrayBuffer,
  device: string,
  value: unknown,
  now: number,
  previous: number,
) {
  const data = envelope.parse(value);
  const record = preferenceRecord.parse(
    JSON.parse(await openPublished(key, device, data, "preferences")),
  );
  checkDate(record, data.expires_at, now, previous);
  return record;
}
