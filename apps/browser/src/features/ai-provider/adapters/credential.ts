import { aiProviderOrigin } from "../domain/settings";
import { readProviderKey } from "./settings";
import type { AiProviderProfile } from "./text";
export async function providerCredential(
  { id, settings }: AiProviderProfile,
  signal: AbortSignal,
  base = settings.base,
) {
  signal.throwIfAborted();
  const credential = await readProviderKey(id, settings);
  if ((settings.provider === "openai" || credential.synced) && !credential.key)
    throw Error(
      credential.synced
        ? "Unlock the synced key in Maintenance → AI provider."
        : "Save an OpenAI API key in Maintenance → AI provider.",
    );
  if (
    !(await chrome.permissions.contains({
      origins: [aiProviderOrigin(base)],
    }))
  )
    throw Error("Allow access to the configured provider.");
  const key = credential.key;
  signal.throwIfAborted();
  return key;
}
