import { CHATGPT_ORIGIN } from "../../../contracts/chatgpt-screenshot";

export const sites = {
  chatgpt: { label: "ChatGPT", origin: CHATGPT_ORIGIN, start: "/" },
  claude: { label: "Claude", origin: "https://claude.ai", start: "/recents" },
  gemini: {
    label: "Gemini",
    origin: "https://gemini.google.com",
    start: "/app",
  },
  grok: { label: "Grok", origin: "https://grok.com", start: "/" },
} as const;
export type Site = keyof typeof sites;
export const providers = Object.keys(sites) as Site[];
export function provider(origin?: string) {
  return providers.find((site) => sites[site].origin === origin);
}
export function siteOf(id: string): Site {
  // Keep 0.26.8's c:<id> and p:<id> keys intact.
  return (
    providers.find(
      (site) =>
        id.startsWith("c:" + site + ":") || id.startsWith("p:" + site + ":"),
    ) ?? "chatgpt"
  );
}
export const patterns = (targets: Site[]) =>
  targets.map((site) => sites[site].origin + "/*");

export function external(site: Exclude<Site, "chatgpt">, u: URL) {
  const path = u.pathname.replace(/\/$/, "");
  const chat = (
    site === "gemini"
      ? /^\/(?:u\/\d+\/)?app\/([\w-]{1,160})$/
      : site === "claude"
        ? /^\/chat\/([\w-]{1,160})$/
        : /^\/c\/([\w-]{1,160})$/
  ).exec(path)?.[1];
  const project =
    site !== "gemini" && /^\/projects?\/([\w-]{1,160})$/.exec(path)?.[1];
  if ((!chat && !project) || chat === "new" || project === "new") return;
  const id = chat
    ? "c:" + site + ":" + chat
    : "p:" + site + ":" + String(project);
  return { id, url: u.origin + path, project: project ? id : "" };
}
export function displayTitle(value: string) {
  const cleaned = value
    .replace(
      /^(?:◌ )?(?:ChatGPT|Claude|Google Gemini|Gemini|Grok)\s*[-–—|]\s*|\s*[-–—|]\s*(?:ChatGPT|Claude|Google Gemini|Gemini|Grok)$/gi,
      "",
    )
    .trim();
  return /^(ChatGPT|Claude|Google Gemini|Gemini|Grok|New chat|New conversation|Untitled|New project)$/i.test(
    cleaned,
  )
    ? ""
    : cleaned;
}
