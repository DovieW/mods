import type { PageMarkdownSnapshot } from "../../../contracts/page-markdown";

// Chrome serializes this function and runs it in the selected tab's isolated world.
export function capturePageMarkdown(
  expected: string,
  budget: number,
  omit: string,
): { snapshot: PageMarkdownSnapshot } | { error: string } {
  const source = document.querySelector("body");
  if (location.href !== expected || !source)
    return { error: "page_markdown_changed" };
  const inert = document.createElement("template").content.ownerDocument;
  const body = inert.importNode(source, true);
  for (const node of body.querySelectorAll(omit)) node.remove();
  const html = body.innerHTML;
  if (html.length > budget) return { error: "page_markdown_limit" };
  function meta(selector: string) {
    return (
      document.head
        .querySelector(selector)
        ?.getAttribute("content")
        ?.slice(0, 2_000) ?? ""
    );
  }
  return {
    snapshot: {
      title: document.title.trim().slice(0, 300),
      url: location.href,
      base: document.baseURI.slice(0, 8_192),
      html,
      description:
        meta('meta[name="description" i]') ||
        meta('meta[property="og:description"]'),
      author: meta('meta[name="author" i]'),
      site: meta('meta[property="og:site_name"]'),
      published: meta('meta[property="article:published_time"]'),
      updated: meta('meta[property="article:modified_time"]'),
      canonical:
        document.head
          .querySelector('link[rel~="canonical" i]')
          ?.getAttribute("href")
          ?.slice(0, 2_000) ?? "",
      language: document.documentElement.lang.slice(0, 64),
    },
  };
}
