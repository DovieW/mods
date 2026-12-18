import {
  pageMarkdownLimits,
  pageMarkdownOmit,
} from "../../../contracts/page-markdown";
import { capturePageMarkdown } from "./page-markdown-capture";

// The sidebar already holds a reference to this exact document. Do not fall
// back to the active tab, export to the clipboard or follow the page's links.
export async function readScopedPage(
  tabId: number,
  documentId: string,
  url: string,
  format: "markdown" | "html",
) {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId, documentIds: [documentId] },
    func: capturePageMarkdown,
    args: [
      url,
      pageMarkdownLimits.characters,
      pageMarkdownOmit +
        ', [role="textbox"], [role="searchbox"], [role="combobox"], [role="password"], [data-private], [autocomplete]',
    ],
  });
  if (!frame?.result || frame.documentId !== documentId || frame.frameId !== 0)
    throw Error("The page changed during extraction.");
  if ("error" in frame.result)
    throw Error(
      frame.result.error === "page_markdown_limit"
        ? "Page too large. Read a smaller section with page_text."
        : "The document changed during extraction.",
    );
  const { snapshot } = frame.result;
  if (format === "markdown") {
    const { readBody } = await import("./page-markdown-converter");
    return readBody(snapshot);
  }
  const template = document.createElement("template");
  template.innerHTML = snapshot.html;
  for (const node of template.content.querySelectorAll("*")) {
    for (const attr of [...node.attributes]) {
      if (!["rowspan", "colspan", "scope", "alt", "role"].includes(attr.name))
        node.removeAttribute(attr.name);
    }
  }
  return template.innerHTML;
}
