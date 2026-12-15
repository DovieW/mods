import { runQtDialog } from "./qt-dialog";
import { readConfig, updateConfig } from "./config";
import { credentialExists } from "./credentials";
import { MODELS, PROVIDERS, resolveModelSettings } from "./models";
import settingsWindow from "./settings.py" with { type: "text" };

export async function showSettings(): Promise<void> {
  const config = await readConfig();
  const credentials = Object.fromEntries(await Promise.all(PROVIDERS.map(async (provider) => {
    const name = `${provider.toUpperCase()}_API_KEY`;
    const status = process.env[name]?.trim() || process.env[`${name}_FILE`]
      ? "Key supplied by the environment"
      : await credentialExists(provider) ? "Encrypted key saved" : "No key configured";
    return [provider, status];
  })));
  const models = MODELS.map((spec) => {
    const { alias, provider, model, reasoningChoices, serviceTiers } = spec;
    return { alias, provider, model, reasoningChoices, serviceTiers, current: resolveModelSettings(spec, config.models[alias]) };
  });

  await runQtDialog("Screenshot Tools Settings", settingsWindow, {
    model: config.model, models, credentials, askWebSearch: config.askWebSearch, askCopyResponse: config.askCopyResponse,
  }, async (update) => {
    await updateConfig(update);
    return { saved: true };
  });
}
