import { decode } from "punycode/";

export const maxAllowedHosts = 24;

const settingsDefaults = {
  enabled: false,
  allowedHosts: [] as string[],
  ignoredCharacters: "",
};

export function normalizeHost(input: string) {
  const value = input.trim();
  if (!value || value.length > 253 || /[\s:/@?#%\\]/u.test(value)) return;
  try {
    const host = new URL("https://" + value).hostname.replace(/\.$/, "");
    if (
      host.length <= 253 &&
      host.split(".").every((label) => /^[a-z0-9-]{1,63}$/.test(label)) &&
      host.split(".").some((label) => label.startsWith("xn--"))
    )
      return host;
  } catch {
    return;
  }
}

export function normalizeIgnoredCharacters(value: string) {
  return [...new Set(value.normalize("NFC"))]
    .filter((character) => !/^[\p{ASCII}\p{C}\s]$/u.test(character))
    .slice(0, 96)
    .join("");
}

export function parseSettings(value: unknown) {
  if (!value || typeof value !== "object") return { ...settingsDefaults };
  const hosts: unknown = Reflect.get(value, "allowedHosts");
  const chars: unknown = Reflect.get(value, "ignoredCharacters");
  return {
    enabled: Reflect.get(value, "enabled") === true,
    allowedHosts: Array.isArray(hosts)
      ? [
          ...new Set(
            hosts.slice(0, maxAllowedHosts).flatMap((item: unknown) => {
              const host = typeof item === "string" && normalizeHost(item);
              return host ? [host] : [];
            }),
          ),
        ]
      : [],
    ignoredCharacters:
      typeof chars === "string"
        ? normalizeIgnoredCharacters(chars.slice(0, 384))
        : "",
  };
}

export function inspectAddress(url: string, ignoredCharacters = "") {
  if (!/^https?:\/\//.test(url) || !url.includes("xn--")) return;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  const ascii = parsed.hostname.replace(/\.$/, "");
  const labels = ascii.split(".").map((value) => {
    if (!value.startsWith("xn--")) return { value, affected: false };
    try {
      const decoded = decode(value.slice(4));
      // Use Chrome's IDNA normalization to verify that the label round-trips.
      if (
        new URL("https://" + decoded + ".example").hostname !==
        value + ".example"
      )
        return { value, affected: false };
      const affected = Array.from(decoded).some(
        (character) =>
          !/^\p{ASCII}$/u.test(character) &&
          !ignoredCharacters.includes(character),
      );
      return { value: decoded, affected };
    } catch {
      return { value, affected: false };
    }
  });
  return labels.some(({ affected }) => affected)
    ? { ascii, labels }
    : undefined;
}
