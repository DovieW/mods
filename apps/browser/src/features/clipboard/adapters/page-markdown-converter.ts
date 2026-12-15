import {
  pageMarkdownOmit,
  type PageMarkdownSnapshot,
} from "../../../contracts/page-markdown";
import {
  convertTables,
  createMarkdownConverter,
} from "../../../platform/chrome/markdown-converter";

const converter = createMarkdownConverter();

function webUrl(value: string, base?: string) {
  const url = URL.parse(value, base);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return;
  url.username = "";
  url.password = "";
  return url.href;
}

function inlineText(value: string) {
  return converter
    .escape(value.replace(/\s+/g, " ").trim())
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function convertPage(page: PageMarkdownSnapshot, captured: string) {
  const url = webUrl(page.url);
  if (!url) throw Error("Unsupported page URL");
  const base = webUrl(page.base) ?? url;
  const fragmentTemplate = document.createElement("template");
  // Parse in the inert template document. The captured markup is never rendered.
  fragmentTemplate.innerHTML = page.html;
  const fragment = fragmentTemplate.content;
  for (const node of fragment.querySelectorAll(pageMarkdownOmit)) node.remove();
  const title = inlineText(
    page.title ||
      fragment.querySelector("h1")?.textContent.slice(0, 300) ||
      new URL(url).hostname,
  );
  for (const heading of fragment.querySelectorAll("h1")) {
    const subheading = fragment.ownerDocument.createElement("h2");
    subheading.append(...heading.childNodes);
    heading.replaceWith(subheading);
  }
  for (const media of fragment.querySelectorAll("img, video, audio")) {
    const label = media.getAttribute("alt") ?? media.getAttribute("aria-label");
    media.replaceWith(label ? ` (${label}) ` : "");
  }
  for (const link of fragment.querySelectorAll("a[href]")) {
    const href = webUrl(link.getAttribute("href") ?? "", base);
    if (href) link.setAttribute("href", href);
    else link.removeAttribute("href");
  }
  convertTables(fragment);
  const canonical = page.canonical && webUrl(page.canonical, base);
  const metadata = [
    ["Site", page.site],
    ["Description", page.description],
    ["Author", page.author],
    ["Published", page.published],
    ["Updated", page.updated],
    ["Language", page.language],
    ["Captured", captured],
  ].flatMap(([label, value]) =>
    value ? [`- **${label}:** ${inlineText(value)}`] : [],
  );
  if (canonical && canonical !== url)
    metadata.push(`- **Canonical URL:** <${canonical}>`);
  const body = converter.turndown(fragment);
  return [
    "<!-- BEGIN WEB PAGE -->",
    `# ${title}`,
    `## Source URL\n\n<${url}>`,
    metadata.join("\n"),
    body || "[No extractable page text.]",
    "<!-- END WEB PAGE -->",
  ].join("\n\n");
}

export function convertPages(pages: PageMarkdownSnapshot[]) {
  const captured = new Date().toISOString();
  return `\n\n${pages.map((page) => convertPage(page, captured)).join("\n\n")}\n\n`;
}
