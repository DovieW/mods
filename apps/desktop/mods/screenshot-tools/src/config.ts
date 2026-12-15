import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { MODELS, modelByAlias, resolveModelSettings, type ModelSettings } from "./models";

const modelSettingsSchema = z.object({
  reasoning: z.enum(["none", "minimal", "low", "medium", "high", "xhigh", "max", "default"]).optional(),
  serviceTier: z.enum(["default", "fast", "flex"]).optional(),
});

const configSchema = z.object({
  model: z.string().optional(),
  models: z.record(z.string(), modelSettingsSchema).optional(),
  askWebSearch: z.boolean().optional(),
  askCopyResponse: z.boolean().optional(),
});

type Config = Required<z.infer<typeof configSchema>>;

export function configPath(): string {
  return join(process.env.XDG_CONFIG_HOME || join(process.env.HOME || "", ".config"), "luna-ocr", "config.json");
}

export async function readConfig(): Promise<Config> {
  try {
    const data: unknown = JSON.parse(await readFile(configPath(), "utf8"));
    const parsed = configSchema.parse(data);
    return {
      model: MODELS.some(({ alias }) => alias === parsed.model) ? parsed.model! : "luna",
      models: parsed.models ?? {},
      askWebSearch: parsed.askWebSearch ?? false,
      askCopyResponse: parsed.askCopyResponse ?? true,
    };
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError ||
        (error as NodeJS.ErrnoException).code === "ENOENT") {
      return { model: "luna", models: {}, askWebSearch: false, askCopyResponse: true };
    }
    throw error;
  }
}

export async function getConfiguredModel(): Promise<string> {
  return (await readConfig()).model;
}

export async function setConfiguredModel(model: string): Promise<void> {
  await updateConfig({ model });
}

export async function updateConfig(input: unknown): Promise<void> {
  const update = configSchema.parse(input);
  if (update.model !== undefined) modelByAlias(update.model);
  for (const [alias, settings] of Object.entries(update.models ?? {})) {
    const model = modelByAlias(alias);
    if (settings.reasoning !== undefined && !model.reasoningChoices.includes(settings.reasoning)) {
      throw new Error(`${alias} does not support that reasoning setting.`);
    }
    if (settings.serviceTier !== undefined && !model.serviceTiers?.includes(settings.serviceTier)) {
      throw new Error(`${alias} does not support that service tier.`);
    }
  }
  if (update.model === undefined && update.askWebSearch === undefined &&
      update.askCopyResponse === undefined && !Object.keys(update.models ?? {}).length) return;

  const path = configPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  // Keep the lock until stdin closes, so GUI and CLI read-modify-write operations serialize.
  const lockCommand = process.platform === "win32"
    ? [process.env.MODS_PYTHON ?? "python", "-I", "-u", "-c",
       "import msvcrt,sys;f=open(sys.argv[1],'a+b');f.seek(0);msvcrt.locking(f.fileno(),msvcrt.LK_LOCK,1);print(1,flush=True);sys.stdin.read()", path + ".lock"]
    : ["flock", "-w", "2", path + ".lock", "sh", "-c", "printf 1; cat >/dev/null"];
  const lock = Bun.spawn(lockCommand, {
    stdin: "pipe", stdout: "pipe", stderr: "inherit",
  });
  const reader = lock.stdout.getReader();
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    if ((await reader.read()).done) throw new Error("Could not lock Screenshot Tools settings. Try saving again.");
    const config = await readConfig();
    if (update.model !== undefined) config.model = update.model;
    if (update.askWebSearch !== undefined) config.askWebSearch = update.askWebSearch;
    if (update.askCopyResponse !== undefined) config.askCopyResponse = update.askCopyResponse;
    for (const [alias, changes] of Object.entries(update.models ?? {})) {
      const settings: ModelSettings = { ...config.models[alias], ...changes };
      const defaults = resolveModelSettings(modelByAlias(alias));
      if (settings.reasoning === defaults.reasoning) delete settings.reasoning;
      if (settings.serviceTier === defaults.serviceTier) delete settings.serviceTier;
      if (Object.keys(settings).length) config.models[alias] = settings;
      else delete config.models[alias];
    }
    await writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, path);
  } finally {
    lock.stdin.end();
    await lock.exited;
    await reader.cancel();
    await rm(temporary, { force: true });
  }
}
