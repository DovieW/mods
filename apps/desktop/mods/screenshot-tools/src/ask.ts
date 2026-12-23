import { managed } from "./bridge";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { readConfig } from "./config";
import { captureRegion, feedback, feedbackScript } from "./desktop";
import { appendHistory, formatHistory, readHistory } from "./history";
import { modelByAlias } from "./models";
import { infer, openOpenAIConversation, type AssistantTurn } from "./provider";
import { runQtDialog } from "./qt-dialog";
import { ASK_SYSTEM_PROMPT, ASK_WEB_SEARCH_GUIDANCE } from "./schema";
import { recordUsage } from "./usage";
import askWindow from "./ask.py" with { type: "text" };

const submission = z.object({ question: z.string().trim().min(1) });

export async function askLuna(initialQuestion: string | undefined, alias: string | undefined, image?: string, web = false): Promise<void> {
  const config = await readConfig();
  const model = modelByAlias(alias ?? config.model);
  const region = image ? new Uint8Array(await readFile(image)) : await captureRegion();
  if (!region) return;
  if (!image) void feedback("captured");

  if (web && !model.webSearch) throw new Error("Select a model with web search.");
  const webSearch = (config.askWebSearch || web) && Boolean(model.webSearch);
  const otherSessions = formatHistory(await readHistory());
  const turns: AssistantTurn[] = [];
  let conversation: Awaited<ReturnType<typeof openOpenAIConversation>> | undefined;
  let sentRegion = false;
  let writes = Promise.resolve();

  try {
    await runQtDialog("Ask AI", askWindow, {
      initialQuestion, webSearch, feedback: feedbackScript(), copyResponse: config.askCopyResponse,
    }, async (message, signal) => {
      const { question } = submission.parse(message);
      if (model.responsesApi && !managed) {
        conversation ??= await openOpenAIConversation(model, fetch, webSearch, signal);
        signal.throwIfAborted();
      }
      const answer = await infer(model, sentRegion ? null : region, "image/png", fetch, {
        settings: config.models[model.alias],
        systemPrompt: webSearch ? `${ASK_SYSTEM_PROMPT}\n\n${ASK_WEB_SEARCH_GUIDANCE}` : ASK_SYSTEM_PROMPT,
        userText: sentRegion ? question
          : `Current question:\n${question}\n\nPotentially unrelated responses from other sessions:\n${otherSessions}`,
        turns: conversation ? undefined : turns,
        conversation,
        webSearch,
        signal,
      });
      sentRegion = Boolean(conversation);
      if (signal.aborted) return {};

      const content = answer.result.content;
      if (!conversation && content) {
        turns.push({ question, answer: content });
        if (turns.length > 5) turns.shift();
      }
      writes = writes.then(async () => {
        await Promise.all([
          recordUsage(model, answer).catch(() => console.error("Could not save Ask AI usage.")),
          content ? appendHistory(content).catch(() => console.error("Could not save Ask AI history.")) : undefined,
        ]);
      });

      return { answer: content, citations: answer.citations };
    });
  } finally {
    await Promise.all([
      writes,
      conversation?.close().catch(() => console.error("Could not clean up the provider conversation.")),
    ]);
  }
}
