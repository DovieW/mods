import { desktopText, type TextChoice } from "./desktop-text";
import { aiProviderOrigin } from "../domain/settings";

import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";
import { readAiProviderProfile, readProviderKey } from "./settings";

export type AiProviderProfile = Awaited<
  ReturnType<typeof readAiProviderProfile>
> & { desktop?: TextChoice };
type AiTextRequest = {
  instructions: string;
  input: string;
  maxOutputTokens?: number;
};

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

async function openProvider(profile: AiProviderProfile, signal: AbortSignal) {
  const { settings } = profile;
  const key = await providerCredential(profile, signal);
  const tier = settings.tier === "provider" ? undefined : settings.tier;
  const effort = settings.effort === "provider" ? undefined : settings.effort;
  const responses = {
    model: settings.model,
    ...(tier ? { service_tier: tier } : {}),
    ...(effort ? { reasoning: { effort } } : {}),
  };
  const chat = {
    model: settings.model,
    reasoning_effort: effort,
    service_tier: tier,
  };
  const api = settings.provider === "openai" ? "responses" : settings.api;
  const fetchOptions = {
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    cache: "no-store",
  } as const;
  if (settings.provider === "openai") {
    const { default: OpenAI } = await import("openai");
    signal.throwIfAborted();
    const client = new OpenAI({
      apiKey: key,
      baseURL: settings.base,
      dangerouslyAllowBrowser: true,
      maxRetries: 0,
      logLevel: "off",
      timeout: 90000,
      fetchOptions,
    });
    return {
      api,
      responses,
      chat,
      send: (
        body: ResponseCreateParamsNonStreaming | Record<string, unknown>,
      ) =>
        client.responses
          .create(body as ResponseCreateParamsNonStreaming, { signal })
          .catch((error: unknown) => {
            signal.throwIfAborted();
            throw providerFailure(
              error && typeof error === "object" && "status" in error
                ? error.status
                : undefined,
            );
          }),
    };
  }
  return {
    api,
    responses,
    chat,
    async send(
      body: ResponseCreateParamsNonStreaming | Record<string, unknown>,
    ): Promise<unknown> {
      signal.throwIfAborted();
      const reply = await fetch(
        settings.base +
          (api === "responses" ? "/responses" : "/chat/completions"),
        {
          ...fetchOptions,
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(key ? { Authorization: `Bearer ${key}` } : {}),
          },
          body: JSON.stringify(body),
          signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
        },
      );
      if (!reply.ok) throw providerFailure(reply.status);
      return reply.json();
    },
  };
}

export async function requestAiText(
  profile: AiProviderProfile,
  { instructions, input, maxOutputTokens = 4096 }: AiTextRequest,
  signal: AbortSignal,
) {
  if (profile.desktop)
    return desktopText(
      profile.id,
      profile.desktop,
      instructions,
      input,
      signal,
    );
  const provider = await openProvider(profile, signal);
  const body =
    provider.api === "responses"
      ? {
          ...provider.responses,
          instructions,
          input,
          max_output_tokens: maxOutputTokens,
          ...(profile.settings.provider === "openai" ? { store: false } : {}),
        }
      : {
          ...provider.chat,
          messages: [
            { role: "system", content: instructions },
            { role: "user", content: input },
          ],
        };
  const result = (await provider.send(body)) as {
    status?: string;
    output_text?: string;
    output?: {
      type?: string;
      content?: { type?: string; text?: string }[];
    }[];
    choices?: { finish_reason?: string; message?: { content?: string } }[];
  };
  let text: unknown;
  if (provider.api === "chat") {
    const choice = result.choices?.[0];
    if (choice?.finish_reason === "stop" || !choice?.finish_reason)
      text = choice?.message?.content;
  } else if (
    result.status === "completed" ||
    (!result.status && profile.settings.provider !== "openai")
  ) {
    text =
      result.output_text ??
      result.output
        ?.flatMap((item) =>
          item.type === "message"
            ? (item.content ?? [])
                .filter((part) => part.type === "output_text")
                .map((part) => part.text)
            : [],
        )
        .join("\n");
  }
  if (typeof text !== "string" || !text.trim())
    throw Error("The provider did not return a complete reply.");
  return text.trim().slice(0, 12000);
}
export { openProvider };

export class AiProviderRequestError extends Error {
  readonly status: number | undefined;

  constructor(status: unknown, message: string) {
    super(message);
    this.status =
      typeof status === "number" && status >= 100 && status <= 599
        ? status
        : undefined;
  }
}

export function providerFailure(status: unknown) {
  if (status === 401 || status === 403)
    return new AiProviderRequestError(
      status,
      "The provider rejected the API key or model access.",
    );
  if (status === 429)
    return new AiProviderRequestError(
      status,
      "The provider reached its rate or quota limit.",
    );
  if (status === 400 || status === 404 || status === 422)
    return new AiProviderRequestError(
      status,
      "Check the provider URL, model, service tier, and reasoning effort.",
    );
  return new AiProviderRequestError(
    status,
    "The provider could not complete the request.",
  );
}
