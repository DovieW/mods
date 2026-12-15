import * as z from "zod/mini";
import {
  hostMatches,
  httpUrl,
  matchesScope,
  normalizeScope,
  scopeFields,
} from "../../../core/rules/scope";
import type { Tab } from "../../../contracts/browser";
import { discardProtection } from "./discard";

export const safeOptions = {
  includeActive: false,
  includePinned: false,
  includeAudible: false,
};
const bounded = (min: number, max: number) =>
  z.int().check(z.minimum(min), z.maximum(max));
const text = z.string().check(z.maxLength(100));
const schema = z.object({
  mode: z.literal(["off", "preview", "auto", "timer"]),
  timer: z.optional(
    z.object({
      minutes: bounded(1, 525600),
      only: z.array(z.string().check(z.maxLength(253))).check(z.maxLength(200)),
      never: z
        .array(z.string().check(z.maxLength(253)))
        .check(z.maxLength(200)),
    }),
  ),
  batch: bounded(1, 10),
  recent: bounded(0, 20),
  metadata: z.boolean(),
  rules: z
    .array(
      z.object({
        ...scopeFields,
        name: text,
        enabled: z.boolean(),
        title: text,
        group: text,
        collapsed: z.boolean(),
        trigger: z.literal([
          "protect",
          "idle",
          "count",
          "memory",
          "heap",
          "growth",
        ]),
        threshold: bounded(1, 1000000),
        idle: bounded(1, 525600),
      }),
    )
    .check(z.maxLength(40)),
});
export type Policy = z.infer<typeof schema>;
export type Rule = Policy["rules"][number];
export const defaultRule: Rule = {
  name: "Background tabs",
  enabled: true,
  scope: "any",
  source: "",
  subdomains: true,
  exceptions: [],
  title: "",
  group: "",
  collapsed: false,
  trigger: "count",
  threshold: 40,
  idle: 30,
};
export const defaults: Policy = {
  mode: "off",
  batch: 2,
  recent: 2,
  metadata: false,
  rules: [defaultRule],
};
export function parsePolicy(raw: unknown) {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return;
  const policy = parsed.data;
  if (policy.mode === "timer" && !policy.timer) return;
  if (policy.timer) {
    for (const key of ["only", "never"] as const) {
      const clean = new Set<string>();
      for (const source of policy.timer[key]) {
        const normalized = normalizeScope({
          ...defaultRule,
          scope: "domain",
          source,
        });
        if (!normalized) return;
        clean.add(normalized.source);
      }
      policy.timer[key] = [...clean];
    }
  }
  for (const rule of policy.rules) {
    const normalized = normalizeScope(rule);
    if (
      !normalized ||
      !rule.name.trim() ||
      (rule.trigger === "idle" && !rule.idle)
    )
      return;
    Object.assign(rule, normalized);
  }
  return policy;
}
export type Signal = { heap?: number; growth?: number; block?: string };
export type Context = {
  now: number;
  memory?: number;
  groups: Map<number, { title?: string; collapsed: boolean }>;
  signals: Map<number, Signal>;
  protectedIds: Set<number>;
  cooldowns: Record<number, number>;
  hot: number[];
};
export function planDiscard(policy: Policy, tabs: Tab[], ctx: Context) {
  const loaded = tabs
    .filter((t) => !t.incognito && !t.discarded && httpUrl(t.url))
    .sort((a, b) => b.lastAccessed - a.lastAccessed);
  const windows = new Map<number, number>();
  const seen = new Set<string>();
  const hot: number[] = [];
  const timer = policy.mode === "timer" ? policy.timer : undefined;
  const rules = policy.rules.flatMap((r, i) => {
    if (!r.enabled || (timer && r.trigger !== "protect")) return [];
    if (r.trigger === "memory") {
      if (
        ctx.memory === undefined ||
        ctx.memory <= r.threshold * (ctx.hot.includes(i) ? 0.95 : 1)
      )
        return [];
      hot.push(i);
    }
    return [r];
  });
  if (timer)
    rules.push({
      ...defaultRule,
      name: "Idle timer",
      trigger: "idle",
      idle: timer.minutes,
    });
  const rows = loaded
    .map((tab) => {
      const group = ctx.groups.get(tab.groupId);
      const n = windows.get(tab.windowId) ?? 0;
      windows.set(tab.windowId, n + 1);
      const duplicate = seen.has(tab.url);
      seen.add(tab.url);
      const signal = ctx.signals.get(tab.id);
      const idle = (ctx.now - (tab.lastAccessed || ctx.now)) / 60000;
      const url = httpUrl(tab.url);
      const matches = rules.filter(
        (r) =>
          url &&
          matchesScope(r, url) &&
          (!r.collapsed || group?.collapsed) &&
          (!r.group ||
            group?.title?.toLowerCase().includes(r.group.toLowerCase())) &&
          (tab.title ?? "").toLowerCase().includes(r.title.toLowerCase()),
      );
      const protect = matches.find((r) => r.trigger === "protect");
      const listed = (domains: string[]) =>
        domains.some((domain) =>
          hostMatches(url?.hostname.replace(/\.$/, "") ?? "", domain, true),
        );
      const blocked =
        discardProtection(tab, safeOptions) ||
        (tab.highlighted && "Selected") ||
        ((tab.splitViewId ?? -1) >= 0 && "Split view") ||
        (ctx.protectedIds.has(tab.id) && "Scheduled or captured") ||
        (protect && "Protected by " + protect.name) ||
        (!(idle >= 1) && "Recently used") ||
        (timer && listed(timer.never) && "Never discard") ||
        (timer &&
          timer.only.length > 0 &&
          !listed(timer.only) &&
          "Outside timer list") ||
        (!timer && n < policy.recent && "Recent in window") ||
        (!timer &&
          (ctx.cooldowns[tab.id] ?? 0) > ctx.now &&
          "Recently discarded") ||
        (/^(meet\.google\.com|teams\.microsoft\.com|docs\.google\.com|.*\.zoom\.us)$/.test(
          url?.hostname ?? "",
        ) &&
          "Meeting or document") ||
        signal?.block;
      const hit = matches.filter(
        (r) =>
          idle >= r.idle &&
          (r.trigger === "idle" ||
            r.trigger === "memory" ||
            (r.trigger === "count" && loaded.length > r.threshold) ||
            (r.trigger === "heap" && (signal?.heap ?? 0) > r.threshold) ||
            (r.trigger === "growth" && (signal?.growth ?? 0) > r.threshold)),
      );
      const spike = hit.some(
        (r) => r.trigger === "heap" || r.trigger === "growth",
      );
      const score =
        Number(spike) * 100000 +
        Number(duplicate) * 10000 +
        Number(group?.collapsed ?? false) * 1000 +
        Math.min(idle, 5000) +
        Math.min(signal?.heap ?? 0, 4000);
      return {
        tab,
        score,
        blocked,
        hit,
        duplicate,
        signal,
        idle: Math.floor(idle),
      };
    })
    .sort((a, b) => b.score - a.score);
  let selected = 0;
  return {
    hot,
    rows: rows.map((row) => {
      const rule = row.hit.find(
        (r) => r.trigger !== "count" || loaded.length - selected > r.threshold,
      );
      const pick = Boolean(!row.blocked && rule && selected < policy.batch);
      if (pick) selected++;
      return {
        ...row,
        pick,
        reason:
          row.blocked ||
          (rule
            ? rule.name +
              " · " +
              rule.trigger +
              (row.duplicate ? " · duplicate" : "") +
              (pick ? "" : " · batch full")
            : "No trigger"),
      };
    }),
  };
}
