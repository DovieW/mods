import { layout, prefix, type Plan } from "../domain/layout";
export function labels(p: Plan) {
  const edits = new Map<number, string>();
  if (p.settings.prefix !== "Off")
    for (const block of layout(p)) {
      const text = prefix(p.topics[block.topic]?.name ?? "", p.settings.prefix);
      for (const id of block.ids) edits.set(id, text);
    }
  return edits;
}
export async function grant(p: Plan, edits: Map<number, string>) {
  if (!edits.size) return;
  const origins = [
    ...new Set(
      p.rows
        .filter((t) => edits.has(t.id))
        .map((t) => {
          const u = new URL(t.url);
          return u.protocol + "//" + u.hostname + "/*";
        }),
    ),
  ];
  if (!(await chrome.permissions.request({ origins })))
    throw Error(
      "Site access declined. Turn off prefixes to sort without access.",
    );
}
export async function title(
  tabId: number,
  url: string,
  expected: string,
  replacement: string,
) {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [url, expected, replacement],
      func: (address, old, value) => {
        if (location.href !== address || document.title !== old) return false;
        document.title = value;
        return true;
      },
    });
    return !!result?.result;
  } catch {
    return false;
  }
}
