export const COPY_PAGE_MARKDOWN = "copy-page-markdown";
export type PageCopyFormat = "clean" | "full" | "text";
export const pageMarkdownMessage = "page-markdown-export";
export const pageMarkdownLimits = { tabs: 50, characters: 4_000_000 };
export const PAGE_MARKDOWN_ORIGINS = ["http://*/*", "https://*/*"];
export const pageMarkdownOmit =
  'script, style, template, noscript, iframe, object, embed, svg, canvas, input, textarea, select, button, [contenteditable]:not([contenteditable="false"]), [data-browser-mods-notice], [hidden], [inert], [aria-hidden="true"]';
export const pageMetadataFields = [
  "description",
  "author",
  "site",
  "published",
  "updated",
  "canonical",
  "language",
] as const;

export type PageMarkdownSnapshot = {
  title: string;
  url: string;
  base: string;
  html: string;
} & Record<(typeof pageMetadataFields)[number], string>;
