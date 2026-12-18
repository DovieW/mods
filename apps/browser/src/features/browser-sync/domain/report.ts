type Limits = { capacity: number; items: number; perItem: number };
type Unit = { key: string; bytes: number };
function category(key: string) {
  if (key.startsWith("mods.chatHistory."))
    return [
      "AI Chat History",
      key.includes(".s.") ? "Saved search" : "Organized link",
    ] as const;
  if (key.startsWith("mods.sharedProfile."))
    return [
      "Profiles",
      /\.\d+$/.test(key) ? "Profile data" : "Profile index",
    ] as const;
  if (key.startsWith("mods.shortcuts."))
    return ["Keyboard shortcuts", "Device assignments"] as const;
  if (key.startsWith("mods.assistant.steps."))
    return ["AI Assistant", "Reusable workflow"] as const;
  if (key.startsWith("mods.assistant."))
    return ["AI Assistant", "Assistant preferences"] as const;
  if (key.startsWith("mods.manager."))
    return ["Extension manager", "Extension preferences"] as const;
  if (
    key.startsWith("mods.scriptExplanationKey.") ||
    key.startsWith("mods.aiProvider.")
  )
    return ["AI provider", "Provider settings"] as const;
  if (key.startsWith("mods.ui."))
    return ["Toolbar popup", "Workspace preferences"] as const;
  if (key.startsWith("tabSwitching"))
    return ["Tab switching", "Tab preferences"] as const;
  if (key.startsWith("mods.dark") || key.startsWith("mods.nativeDark"))
    return ["Dark mode", "Theme settings"] as const;
  return ["Other preferences", "Setting"] as const;
}
// Deliberately drop keys. Even their suffixes can include account or device IDs.
export function report(
  units: Unit[],
  used: number,
  limits: Limits,
  at: number,
) {
  const counts = new Map<string, number>();
  const rows = units
    .map(({ key, bytes }) => {
      const [group, kind] = category(key);
      const n = (counts.get(kind) ?? 0) + 1;
      counts.set(kind, n);
      return { group, label: kind + " " + String(n), bytes };
    })
    .sort((a, b) => b.bytes - a.bytes);
  const groups = [...new Set(rows.map((r) => r.group))]
    .map((name) => {
      const items = rows.filter((r) => r.group === name);
      return {
        name,
        items: items.length,
        bytes: items.reduce((sum, r) => sum + r.bytes, 0),
      };
    })
    .sort((a, b) => b.bytes - a.bytes);
  const near = rows.filter((r) => r.bytes >= limits.perItem * 0.9).length;
  return {
    used,
    free: Math.max(0, limits.capacity - used),
    limits,
    groups,
    rows,
    at,
    near,
  };
}
