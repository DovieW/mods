import { Readability, isProbablyReaderable } from "@mozilla/readability";
import type { PageCopyFormat } from "../../../contracts/page-markdown";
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

// Prefer explicit page landmarks for apps, product specs, code and tables.
// Reader View works well on editorial pages that omit those landmarks.
// All parsing happens in inert documents, with no script or resource loads.
function cleanContent(source: DocumentFragment, base: string) {
  const landmarks = source.querySelectorAll("main,[role=main]");
  const articles = source.querySelectorAll("article");
  const main =
    landmarks.length === 1
      ? landmarks[0]
      : articles.length === 1
        ? articles[0]
        : undefined;
  const content = source.ownerDocument.createDocumentFragment();
  if (
    main &&
    (main.textContent.trim().length >= 60 || main.querySelector("pre,table"))
  ) {
    content.append(main.cloneNode(true));
  } else if (
    !source.querySelector("pre,table,[role=grid]") &&
    articles.length <= 1
  ) {
    const doc = document.implementation.createHTMLDocument();
    const link = doc.createElement("base");
    link.href = base;
    doc.head.append(link);
    doc.body.append(source.cloneNode(true));
    try {
      if (isProbablyReaderable(doc)) {
        const article = new Readability(doc, {
          serializer: (node) => node,
          maxElemsToParse: 25000,
          disableJSONLD: true,
        }).parse();
        if (article?.content && (article.length ?? 0) >= 350)
          content.append(article.content);
      }
    } catch {
      // Malformed or oversized articles still have the sanitized original.
    }
  }
  if (!content.hasChildNodes()) content.append(source.cloneNode(true));
  for (const node of content.querySelectorAll(
    'nav,[role=navigation],[role=banner],[role=contentinfo],body > footer,[role=dialog], [aria-modal=true], ins.adsbygoogle, [data-ad-slot], [id^="onetrust-"], .cookie-banner',
  ))
    node.remove();
  for (const node of Array.from(content.children))
    if (node.matches("header,footer,aside")) node.remove();
  return content.textContent.trim() ||
    content.querySelector("img[alt],table,pre")
    ? content
    : source;
}

function plainText(fragment: DocumentFragment) {
  for (const node of fragment.querySelectorAll(
    "p,div,li,h1,h2,h3,h4,h5,h6,br,tr,pre,blockquote,section,article",
  ))
    node.after("\n");
  for (const node of fragment.querySelectorAll("td,th")) node.after("\t");
  return fragment.textContent
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function convertPage(
  page: PageMarkdownSnapshot,
  captured: string,
  format: PageCopyFormat = "clean",
  bodyOnly = false,
) {
  const url = webUrl(page.url);
  if (!url) throw Error("Unsupported page URL");
  const base = webUrl(page.base) ?? url;
  const template = document.createElement("template");
  template.innerHTML = page.html;
  const source = template.content;
  for (const node of source.querySelectorAll(pageMarkdownOmit)) node.remove();
  const fragment = format === "full" ? source : cleanContent(source, base);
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
    if (href && bodyOnly) {
      const destination = new URL(href);
      destination.search = "";
      destination.hash = "";
      link.setAttribute("href", destination.href);
      link.removeAttribute("title");
    } else if (href) link.setAttribute("href", href);
    else link.removeAttribute("href");
  }
  if (format === "text") return plainText(fragment);
  convertTables(fragment);
  if (bodyOnly) return converter.turndown(fragment);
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

export function readBody(page: PageMarkdownSnapshot) {
  return convertPage(page, "", "clean", true);
}

export function convertPages(
  pages: PageMarkdownSnapshot[],
  format: PageCopyFormat = "clean",
) {
  const captured = new Date().toISOString();
  const content = pages
    .map((page) => convertPage(page, captured, format))
    .join("\n\n");
  return format === "text" ? content : `\n\n${content}\n\n`;
}
