import * as z from "zod/mini";

const client = "bglocbmjdnabacenioijcnlpdfgdnfpk";
const key = "kol.siteRules.v1";
const provider = z.literal(["groq", "openai"]);
const model = z.string().check(z.minLength(1), z.maxLength(128));
const rule = z.strictObject({
  pattern: z.string().check(z.minLength(1), z.maxLength(1024)),
  autoEnter: z.optional(z.boolean()),
  provider: z.optional(provider),
  model: z.optional(model),
  cleanup: z.optional(z.boolean()),
  cleanupProvider: z.optional(provider),
  cleanupModel: z.optional(model),
  serviceTier: z.optional(z.literal(["default", "fast", "flex", "ultrafast"])),
  effort: z.optional(
    z.literal(["auto", "none", "low", "medium", "high", "xhigh", "max"]),
  ),
  cleanupPrompt: z.optional(z.string().check(z.maxLength(8192))),
});
const message = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("kol.read.v1") }),
  z.strictObject({
    op: z.literal("kol.write.v1"),
    revision: z.int().check(z.gte(0)),
    rules: z.array(rule).check(z.maxLength(100)),
  }),
]);
const state = z.strictObject({
  revision: z.int().check(z.gte(0)),
  rules: z.array(rule).check(z.maxLength(100)),
});

async function handle(request: z.infer<typeof message>) {
  const saved = await chrome.storage.local.get(key);
  const current = state.parse(saved[key] ?? { revision: 0, rules: [] });
  if (request.op === "kol.read.v1") return current;
  if (request.revision !== current.revision) return { error: "conflict" };
  const next = { revision: current.revision + 1, rules: request.rules };
  await chrome.storage.local.set({ [key]: next });
  return next;
}

export function registerKolRules() {
  let queue = Promise.resolve();
  chrome.runtime.onMessageExternal.addListener(
    (raw: unknown, sender, reply) => {
      if (sender.id !== client || sender.tab?.incognito) return false;
      const parsed = message.safeParse(raw);
      if (!parsed.success) return false;
      if (
        parsed.data.op === "kol.write.v1" &&
        sender.url !== "chrome-extension://" + client + "/popup.html"
      )
        return false;
      queue = queue
        .then(() => handle(parsed.data))
        .then(
          (value) => {
            reply(value);
          },
          () => {
            reply({ error: "storage" });
          },
        )
        .catch(() => undefined);
      return true;
    },
  );
}
