export const maxDiscardBatch = 5000;
export const maxDiscardUrlLength = 16000;

export type DiscardOptions = {
  includeActive: boolean;
  includePinned: boolean;
  includeAudible: boolean;
  sourceTabId?: number;
};

export type DiscardTarget = { id: number; windowId: number; url: string };

const popupScopes = [
  "current",
  "window",
  "domain",
  "subdomains",
  "browser",
] as const;
export type PopupDiscardSource = DiscardTarget & {
  scope: (typeof popupScopes)[number];
};
export type DiscardPlan = DiscardOptions & {
  tabs: DiscardTarget[];
  popupSource?: PopupDiscardSource;
};

export type DiscardSummary = {
  discarded: number;
  skipped: Record<string, number>;
};

function validId(id: unknown): id is number {
  return typeof id === "number" && Number.isSafeInteger(id) && id >= 0;
}

export function parseTabTarget(value: unknown): DiscardTarget | undefined {
  if (!value || typeof value !== "object") return;
  const { id, windowId, url } = value as Partial<
    Record<keyof DiscardTarget, unknown>
  >;
  if (
    validId(id) &&
    validId(windowId) &&
    typeof url === "string" &&
    url.length <= maxDiscardUrlLength
  )
    return { id, windowId, url };
}

export function parseDiscardPlan(value: unknown): DiscardPlan | undefined {
  if (!value || typeof value !== "object") return;
  const plan = value as Partial<Record<keyof DiscardPlan, unknown>>;
  if (
    typeof plan.includeActive !== "boolean" ||
    typeof plan.includePinned !== "boolean" ||
    typeof plan.includeAudible !== "boolean" ||
    (plan.sourceTabId !== undefined && !validId(plan.sourceTabId)) ||
    !Array.isArray(plan.tabs) ||
    plan.tabs.length < 1 ||
    plan.tabs.length > maxDiscardBatch
  )
    return;
  let popupSource: PopupDiscardSource | undefined;
  if (plan.popupSource !== undefined) {
    const source = plan.popupSource;
    if (!source || typeof source !== "object") return;
    const { id, windowId, url, scope } = source as Partial<PopupDiscardSource>;
    if (
      !validId(id) ||
      !validId(windowId) ||
      typeof url !== "string" ||
      url.length > maxDiscardUrlLength ||
      scope === undefined ||
      !popupScopes.includes(scope)
    )
      return;
    popupSource = { id, windowId, url, scope };
  }
  const tabs = new Map<number, DiscardTarget>();
  for (const raw of plan.tabs as unknown[]) {
    const target = parseTabTarget(raw);
    if (!target || tabs.has(target.id)) return;
    tabs.set(target.id, target);
  }
  return {
    includeActive: plan.includeActive,
    includePinned: plan.includePinned,
    includeAudible: plan.includeAudible,
    ...(plan.sourceTabId === undefined
      ? {}
      : { sourceTabId: plan.sourceTabId }),
    tabs: [...tabs.values()],
    ...(popupSource ? { popupSource } : {}),
  };
}
