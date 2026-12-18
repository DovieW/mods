import { z } from "zod";
import { sha256 } from "../../../platform/crypto/sha256";
import { readEditingProfile } from "../../../platform/storage/settings-profiles";
import { controls } from "./controls";

// Only closed, value-free opcodes and opaque digests cross devices. Usage,
// page content, input values, raw URLs, labels and old revisions never do.
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const id = z.string().regex(/^[0-9a-f]{24}$/);
const step = z
  .strictObject({
    action: z.enum([
      "fill",
      "select",
      "submit",
      "click",
      "check",
      "uncheck",
      "hover",
      "scroll_into_view",
      "wait_visible",
    ]),
    via: z.enum(["page", "playwright"]),
    intent: z.enum(["search", "filter", "navigate", "inspect"]),
    key: digest,
    semantic: digest,
  })
  .refine((s) =>
    s.via === "page"
      ? !["hover", "scroll_into_view", "wait_visible"].includes(s.action)
      : !["fill", "select", "check", "uncheck", "submit"].includes(s.action),
  );
const procedure = z.strictObject({
  format: z.literal(1),
  site: id,
  steps: z.array(step).min(1).max(6),
});
type Procedure = z.infer<typeof procedure>;
export type Step = z.infer<typeof step>;
const local = z.strictObject({
  script: procedure,
  previous: procedure.optional(),
  used: z.number().int(),
  runs: z.number().int(),
  pending: z.boolean(),
});
type Local = z.infer<typeof local>;
const bucket = z.strictObject({
  epoch: z.string(),
  records: z.record(id, local),
});
type Bucket = z.infer<typeof bucket>;
const prefix = "mods.assistant.steps.";
const limit = 100;
const short = async (input: string) => (await sha256(input)).slice(0, 24);
async function identity(script: Procedure) {
  return short(
    JSON.stringify([
      script.site,
      script.steps.map((s) => [s.action, s.via, s.semantic]),
    ]),
  );
}
export async function workspaceContext() {
  const [profile, access] = await Promise.all([
    readEditingProfile(),
    controls(),
  ]);
  return {
    profile: await short(profile?.id ?? "personal"),
    shared: profile?.shared === true,
    enabled: access.values.memory,
  };
}
type Context = Awaited<ReturnType<typeof workspaceContext>>;
const keyPrefix = (ctx: Context) => prefix + ctx.profile + ".";
export async function ensureContext(ctx: Context) {
  const now = await workspaceContext();
  if (
    !now.enabled ||
    ctx.profile !== now.profile ||
    ctx.shared !== now.shared ||
    !ctx.enabled
  )
    throw Error("Assistant workspace or profile changed. Start a new turn.");
}

async function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("mods.assistant.workspace", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("profiles");
    open.onerror = () => {
      reject(Error("Workspace unavailable."));
    };
    open.onsuccess = () => {
      resolve(open.result);
    };
  });
}
async function localStore(key: string, save?: Bucket) {
  const db = await database();
  try {
    return await new Promise<Bucket>((resolve, reject) => {
      const tx = db.transaction("profiles", save ? "readwrite" : "readonly");
      const store = tx.objectStore("profiles");
      const op = save ? store.put(save, key) : store.get(key);
      tx.onabort = () => {
        reject(Error("Workspace could not be saved."));
      };
      tx.oncomplete = () => {
        if (save || op.result === undefined) {
          resolve(save ?? { epoch: "initial", records: {} });
          return;
        }
        const result = bucket.safeParse(op.result);
        if (result.success) resolve(result.data);
        else
          reject(
            Error("Unknown workspace format. Saved steps were left untouched."),
          );
      };
    });
  } finally {
    db.close();
  }
}
const same = (a: Procedure, b: Procedure) =>
  JSON.stringify(a) === JSON.stringify(b);
function trim(state: Bucket) {
  const ordered = Object.entries(state.records).sort(
    ([, a], [, b]) => b.used - a.used,
  );
  for (const [old] of ordered.slice(limit))
    Reflect.deleteProperty(state.records, old);
}
async function reconcile(ctx: Context, state: Bucket) {
  const stem = keyPrefix(ctx);
  const area = chrome.storage.sync;
  if (!ctx.shared) return;
  const cloud: Record<string, unknown> = await area.get(null);
  const epoch = cloud[stem + "reset"] ?? "initial";
  if (
    typeof epoch !== "string" ||
    (epoch !== "initial" && !z.uuid().safeParse(epoch).success)
  )
    throw Error("A newer workspace format is in use.");
  if (epoch !== state.epoch) {
    state.epoch = epoch;
    state.records = {};
  }
  const root = stem + state.epoch + ".";
  for (const [key, data] of Object.entries(cloud)) {
    if (!key.startsWith(root)) continue;
    const parsed = procedure.safeParse(data);
    if (!parsed.success) continue;
    const script = parsed.data;
    const name = await identity(script);
    if (key !== root + name) continue;
    const old = state.records[name];
    if (old?.pending || (old && same(old.script, script))) continue;
    state.records[name] = {
      script,
      ...(old ? { previous: old.script } : {}),
      used: old?.used ?? 0,
      runs: old?.runs ?? 0,
      pending: false,
    };
  }
  trim(state);
  // Keep room for the rest of this profile. Quota or connectivity failures
  // leave the local revision usable and retry on the next workspace access.
  const updates: Record<string, Procedure> = {};
  const pending: Local[] = [];
  let used = await area.getBytesInUse(null);
  let own = Object.entries(cloud)
    .filter(([key]) => key.startsWith(prefix))
    .reduce((n, [key, v]) => n + key.length + JSON.stringify(v).length, 0);
  for (const [name, entry] of Object.entries(state.records)) {
    if (!entry.pending) continue;
    const key = root + name;
    const before = cloud[key];
    if (before !== undefined && !procedure.safeParse(before).success) continue;
    const size = JSON.stringify(entry.script).length + key.length;
    const diff =
      size -
      (before !== undefined ? JSON.stringify(before).length + key.length : 0);
    if (size > 7600 || own + diff > 32_000 || used + diff > 91_000) continue;
    own += diff;
    used += diff;
    updates[key] = entry.script;
    pending.push(entry);
  }
  if (!pending.length) return;
  await ensureContext(ctx);
  await area.set(updates);
  for (const entry of pending) entry.pending = false;
}
async function access<T>(
  ctx: Context,
  read: (state: Bucket) => T,
  write = false,
) {
  return navigator.locks.request(prefix + ctx.profile, async () => {
    await ensureContext(ctx);
    const state = await localStore(ctx.profile);
    const before = JSON.stringify(state);
    let sync = true;
    try {
      await reconcile(ctx, state);
    } catch {
      sync = false;
    }
    await ensureContext(ctx);
    const result = read(state);
    if (write && sync)
      await reconcile(ctx, state).catch(() => {
        sync = false;
      });
    if (JSON.stringify(state) !== before) await localStore(ctx.profile, state);
    return { result, sync };
  });
}
const siteId = (url: string) => short(new URL(url).origin);
export async function lookupSteps(ctx: Context, url: string) {
  const site = await siteId(url);
  return (
    await access(ctx, (state) =>
      Object.entries(state.records)
        .filter(([, entry]) => entry.script.site === site)
        .sort(([, a], [, b]) => b.used - a.used)
        .slice(0, 20)
        .map(([id, entry]) => ({
          id,
          steps: entry.script.steps,
          uses: entry.runs,
          previous: entry.previous?.steps,
        })),
    )
  ).result;
}
export async function rememberSteps(ctx: Context, url: string, steps: Step[]) {
  const script = procedure.parse({ format: 1, site: await siteId(url), steps });
  const name = await identity(script);
  const { result } = await access(
    ctx,
    (state) => {
      const old = state.records[name];
      const changed = !old || !same(old.script, script);
      const entry: Local = {
        ...old,
        ...(changed && old ? { previous: old.script } : {}),
        script,
        used: Date.now(),
        runs: (old?.runs ?? 0) + 1,
        pending: ctx.shared && (changed || old.pending),
      };
      state.records[name] = entry;
      trim(state);
      return entry;
    },
    true,
  );
  return {
    id: name,
    storage: !ctx.shared ? "local" : result.pending ? "pending" : "synced",
  };
}
export async function workspaceStatus() {
  const ctx = await workspaceContext();
  if (!ctx.enabled)
    return { count: 0, shared: ctx.shared, pending: 0, available: true };
  const { result, sync } = await access(ctx, (state) => ({
    count: Object.keys(state.records).length,
    pending: Object.values(state.records).filter((entry) => entry.pending)
      .length,
  }));
  return { ...result, shared: ctx.shared, available: sync };
}
export async function clearWorkspace(ctx: Context) {
  return navigator.locks.request(prefix + ctx.profile, async () => {
    const now = await workspaceContext();
    if (ctx.profile !== now.profile || ctx.shared !== now.shared)
      throw Error("The selected profile changed.");
    const epoch = crypto.randomUUID();
    if (ctx.shared) {
      const stem = keyPrefix(ctx);
      const keys = Object.keys(await chrome.storage.sync.get(null)).filter(
        (key) => key.startsWith(stem) && key !== stem + "reset",
      );
      await chrome.storage.sync.set({ [stem + "reset"]: epoch });
      if (keys.length) await chrome.storage.sync.remove(keys);
    }
    await localStore(ctx.profile, { epoch, records: {} });
  });
}
