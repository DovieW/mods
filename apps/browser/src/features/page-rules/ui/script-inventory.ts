import type { ScriptScan } from "../adapters/inspect";
import type { ScriptRow } from "../adapters/script-source";

export type InventoryItem = {
  row: ScriptRow;
  name: string;
  origin: string;
  description: string;
  site: string;
  discovery: string[];
};

export function scriptInventory(
  scan: ScriptScan,
  pageOrigin: string,
): InventoryItem[] {
  const inline: InventoryItem[] = scan.inline.map(
    ({ index, type, fingerprint, location, length }) => ({
      row: { type: "inline", id: `inline-${index}`, index, fingerprint },
      name: `Inline script ${index}`,
      origin: location,
      site: pageOrigin,
      discovery: ["Script tag"],
      description: `${type} · ${length.toLocaleString()} characters`,
    }),
  );
  const external: InventoryItem[] = scan.urls.map((url) => {
    const address = new URL(url);
    return {
      row: { type: "external", id: url, url, fingerprint: "" },
      name: address.pathname.split("/").filter(Boolean).at(-1) ?? address.host,
      origin: address.host,
      site: address.origin,
      discovery: scan.discovery[url] ?? [],
      description: [
        address.origin === pageOrigin ? "Same origin" : "Cross origin",
        ...(scan.discovery[url] ?? []),
      ].join(" · "),
    };
  });
  return [...inline, ...external];
}

// Providers can return plain labels or Markdown headings. Keep the body as text.
export function explanationSections(text: string) {
  const sections: { label: string; text: string }[] = [];
  for (const line of text.split(/\r?\n/)) {
    const heading =
      /^\s*(?:#{1,6}\s+)?(?:\*\*)?(Purpose|Evidence|Uncertainty)(?:\*\*)?\s*(?::(?:\*\*)?\s*|(?:\*\*)?\s*$)(.*)$/i.exec(
        line,
      );
    if (heading?.[1]) {
      const label = heading[1].toLowerCase();
      sections.push({
        label: label.charAt(0).toUpperCase() + label.slice(1),
        text: heading[2] ?? "",
      });
    } else {
      const last = sections.at(-1);
      if (last) last.text += "\n" + line;
      else sections.push({ label: "", text: line });
    }
  }
  return sections
    .map((s) => ({ ...s, text: s.text.trim() }))
    .filter((s) => s.text || s.label);
}
