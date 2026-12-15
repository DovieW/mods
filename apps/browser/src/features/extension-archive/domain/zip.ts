import { strFromU8, unzipSync, zipSync, type Unzipped } from "fflate";
import * as z from "zod/mini";

import { maxArchiveBytes } from "./limits";

const maxExpandedBytes = 128 * 1024 * 1024;
const maxEntries = 12_000;
const maxPath = 480;
const manifestSchema = z.object({
  name: z.string().check(z.minLength(1), z.maxLength(240)),
  version: z.string().check(z.regex(/^\d{1,5}(?:\.\d{1,5}){0,3}$/)),
  default_locale: z.optional(
    z.string().check(z.regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,23}$/)),
  ),
});
function zipBytes(bytes: Uint8Array) {
  if (bytes.byteLength < 4 || bytes.byteLength > maxArchiveBytes)
    throw Error("Choose an archive smaller than 64 MB.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let start = 0;
  if (view.getUint32(0, true) === 0x34327243) {
    if (bytes.length < 12) throw Error("This CRX is incomplete.");
    const version = view.getUint32(4, true);
    if (version === 3) start = 12 + view.getUint32(8, true);
    else if (version === 2 && bytes.length >= 16)
      start = 16 + view.getUint32(8, true) + view.getUint32(12, true);
    else throw Error("This CRX format is unsupported.");
  }
  if (start + 4 > bytes.length || view.getUint32(start, true) !== 0x04034b50)
    throw Error("The file does not contain a ZIP package.");
  return bytes.subarray(start);
}

function validEntry(path: string) {
  if (
    !path ||
    path.length > maxPath ||
    /[\\:<>"|?*\u0000-\u001f\u007f]/.test(path)
  )
    return false;
  return path
    .replace(/\/$/, "")
    .split("/")
    .every(
      (part) =>
        Boolean(part) &&
        part !== "." &&
        part !== ".." &&
        !/[. ]$/.test(part) &&
        !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part) &&
        !["__proto__", "prototype", "constructor"].includes(part),
    );
}

function parseJSON(bytes: Uint8Array | undefined): unknown {
  if (!bytes || bytes.length > 2 * 1024 * 1024) return undefined;
  try {
    return JSON.parse(strFromU8(bytes));
  } catch {
    return undefined;
  }
}

function unpack(bytes: Uint8Array) {
  const names = new Map<string, number>();
  const normalizedNames = new Set<string>();
  let expanded = 0;
  let entries: Unzipped;
  try {
    entries = unzipSync(zipBytes(bytes), {
      filter(entry) {
        const { name, originalSize } = entry;
        const normalized = name
          .normalize("NFC")
          .replace(/\/$/, "")
          .toLowerCase();
        if (
          !validEntry(name) ||
          normalizedNames.has(normalized) ||
          normalizedNames.size >= maxEntries
        )
          throw Error(
            "The archive contains unsafe or duplicate paths, or too many entries.",
          );
        normalizedNames.add(normalized);
        expanded += originalSize;
        if (expanded > maxExpandedBytes)
          throw Error("The expanded ZIP exceeds 128 MB.");
        if (name.endsWith("/")) return false;
        names.set(name, originalSize);
        return true;
      },
    });
  } catch (reason) {
    if (reason instanceof Error && !("code" in reason)) throw reason;
    throw Error("The ZIP file is damaged.");
  }
  for (const [name, size] of names) {
    if (!entries[name] || entries[name].length !== size)
      throw Error("An archive entry is incomplete.");
    for (
      let slash = name.indexOf("/");
      slash >= 0;
      slash = name.indexOf("/", slash + 1)
    ) {
      if (names.has(name.slice(0, slash)))
        throw Error("An archive path conflicts with a file.");
    }
  }
  return entries;
}

function rootEntries(entries: Unzipped) {
  if (entries["manifest.json"]) return entries;
  const files = Object.keys(entries).filter(
    (name) => !name.startsWith("__MACOSX/"),
  );
  const wrapper = files[0]?.split("/")[0];
  if (
    !wrapper ||
    !entries[`${wrapper}/manifest.json`] ||
    !files.every((name) => name.startsWith(`${wrapper}/`))
  )
    throw Error(
      "The archive needs a manifest.json at the root or inside one folder.",
    );
  return Object.fromEntries(
    files.map((name) => [name.slice(wrapper.length + 1), entries[name]]),
  ) as Unzipped;
}

export function extensionZip(bytes: Uint8Array) {
  const entries = rootEntries(unpack(bytes));
  const result = manifestSchema.safeParse(parseJSON(entries["manifest.json"]));
  if (!result.success)
    throw Error("The manifest needs a valid extension name and version.");
  const { name, version, default_locale } = result.data;
  const key = /^__MSG_([\w@]+)__$/i.exec(name)?.[1]?.toLowerCase();
  let title = name;
  if (key && default_locale) {
    const messages = z.record(z.string(), z.object({ message: z.string() }));
    const dictionary = messages.safeParse(
      parseJSON(entries[`_locales/${default_locale}/messages.json`]),
    );
    if (dictionary.success) {
      const localized = Object.entries(dictionary.data).find(
        ([id]) => id.toLowerCase() === key,
      );
      if (localized?.[1].message.trim())
        title = localized[1].message.trim().slice(0, 240);
    }
  }
  const safe = title
    .normalize("NFKD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 100)
    .replace(/^-+|-+$/g, "");
  return {
    name: `${safe || "extension"}-v${version}.zip`,
    bytes: zipSync(entries, { level: 0 }),
  };
}
