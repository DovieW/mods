import { z } from "zod";
import { zodResponseFormat, zodTextFormat } from "openai/helpers/zod";
import { aiProviderOrigin, assistantBase } from "../domain/settings";
import { openConversationProvider, testCompatibility } from "./conversations";
import { openProvider, type AiProviderProfile } from "./text";

export const providerTests = [
  ["task", "Test task API and Structured Outputs"],
  ["responses", "Test Responses streaming"],
  ["conversations", "Test Conversations"],
  ["tools", "Test function calling"],
  ["programmatic", "Test Programmatic Tool Calling"],
] as const;

const probe = z.object({ answer: z.literal("ok") });

export async function testProvider(
  profile: AiProviderProfile,
  test: (typeof providerTests)[number][0],
) {
  const base =
    test === "task" ? profile.settings.base : assistantBase(profile.settings);
  if (
    !(await chrome.permissions.request({ origins: [aiProviderOrigin(base)] }))
  )
    throw Error("Provider access was declined.");
  const signal = AbortSignal.timeout(60_000);
  if (test === "task") {
    const provider = await openProvider(profile, signal);
    const prompt = 'Return a JSON object with answer set to "ok".';
    const result = await provider.send(
      provider.api === "responses"
        ? {
            ...provider.responses,
            input: prompt,
            store: false,
            max_output_tokens: 512,
            text: { format: zodTextFormat(probe, "browser_mods_probe") },
          }
        : {
            ...provider.chat,
            messages: [{ role: "user", content: prompt }],
            response_format: zodResponseFormat(probe, "browser_mods_probe"),
          },
    );
    const reply = z
      .object({
        output_text: z.string().optional(),
        output: z
          .array(
            z.object({
              content: z
                .array(z.object({ text: z.string().optional() }))
                .optional(),
            }),
          )
          .optional(),
        choices: z
          .array(
            z.object({ message: z.object({ content: z.string().nullish() }) }),
          )
          .optional(),
      })
      .parse(result);
    const text =
      reply.output_text ??
      reply.output
        ?.flatMap((item) => item.content ?? [])
        .map((part) => part.text ?? "")
        .join("") ??
      reply.choices?.[0]?.message.content;
    if (!text || !probe.safeParse(JSON.parse(text)).success)
      throw Error(
        "The task model did not return the requested structured output.",
      );
    return;
  }
  const provider = await openConversationProvider(profile, signal);
  if (test === "conversations") {
    const id = await provider.create();
    try {
      await provider.items(id, 1);
    } finally {
      await provider.remove(id);
    }
    return;
  }
  if (test === "responses") {
    let text = "";
    const result = await provider.respond(
      { input: 'Reply with "OK".', max_output_tokens: 512 },
      (delta) => {
        text += delta;
      },
      false,
    );
    if (result.status !== "completed" || !text.trim())
      throw Error("Responses did not stream a complete reply.");
    return;
  }
  await testCompatibility(provider, test === "programmatic", false);
}
