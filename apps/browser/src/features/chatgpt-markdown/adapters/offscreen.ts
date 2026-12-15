import {
  chatgptExportLimits,
  chatgptMarkdownMessage,
  type ChatgptSnapshot,
} from "../../../contracts/chatgpt-markdown";

function isSnapshot(value: unknown): value is ChatgptSnapshot {
  if (!value || typeof value !== "object") return false;
  const { title, messages } = value as Record<string, unknown>;
  if (
    typeof title !== "string" ||
    title.length > 200 ||
    !Array.isArray(messages) ||
    !messages.length ||
    messages.length > chatgptExportLimits.turns
  )
    return false;
  let characters = 0;
  return messages.every((entry: unknown) => {
    if (!entry || typeof entry !== "object") return false;
    const message = entry as Record<string, unknown>;
    if (
      (message.role !== "user" && message.role !== "assistant") ||
      typeof message.html !== "string"
    )
      return false;
    characters += message.html.length;
    return characters <= chatgptExportLimits.characters;
  });
}

function saveMarkdown(filename: string, markdown: string) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(
    new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
  );
  try {
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    return true;
  } finally {
    link.remove();
    // Allow Chrome's download manager to open the object URL.
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 30_000);
  }
}

export function registerChatgptMarkdown(copyText: (text: string) => boolean) {
  chrome.runtime.onMessage.addListener((raw: unknown, sender, respond) => {
    if (
      sender.id !== chrome.runtime.id ||
      sender.tab ||
      sender.url !== chrome.runtime.getURL("background.js") ||
      !raw ||
      typeof raw !== "object"
    )
      return false;
    const { target, type, mode, snapshot } = raw as Record<string, unknown>;
    if (target !== "offscreen" || type !== chatgptMarkdownMessage) return false;
    if ((mode !== "copy" && mode !== "download") || !isSnapshot(snapshot)) {
      respond({ ok: false });
      return false;
    }
    void import("./markdown")
      .then(({ convertConversation, markdownFilename }) => {
        const markdown = convertConversation(snapshot);
        const ok =
          mode === "copy"
            ? copyText(markdown)
            : saveMarkdown(markdownFilename(snapshot.title), markdown);
        respond({ ok });
      })
      .catch(() => {
        respond({ ok: false });
      });
    return true;
  });
}
