export const chatgptMarkdownCommands = {
  copy: "copy-chatgpt-markdown",
  download: "download-chatgpt-markdown",
} as const;

export const chatgptMarkdownMessage = "chatgpt-markdown-export";

export const chatgptExportLimits = {
  turns: 3000,
  characters: 4_000_000,
  durationMs: 20_000,
};

export type ChatgptExportMode = keyof typeof chatgptMarkdownCommands;

export interface ChatgptMessage {
  role: "user" | "assistant";
  html: string;
}

export interface ChatgptSnapshot {
  title: string;
  messages: ChatgptMessage[];
}

export type ChatgptCapture =
  | {
      error:
        | "chatgpt_export_empty"
        | "chatgpt_export_changed"
        | "chatgpt_export_streaming"
        | "chatgpt_export_incomplete"
        | "chatgpt_export_size";
    }
  | { snapshot: ChatgptSnapshot };
