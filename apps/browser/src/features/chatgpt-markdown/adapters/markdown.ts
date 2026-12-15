import type { ChatgptSnapshot } from "../../../contracts/chatgpt-markdown";
import { CHATGPT_ORIGIN } from "../../../contracts/chatgpt-screenshot";
import {
  convertTables,
  createMarkdownConverter,
} from "../../../platform/chrome/markdown-converter";

const converter = createMarkdownConverter();
converter.addRule("equations", {
  filter: (node) => node.hasAttribute("data-export-equation"),
  replacement(_content, node) {
    const math = node.textContent;
    return node.getAttribute("data-export-equation") === "block"
      ? `\n\n$$\n${math}\n$$\n\n`
      : `$${math}$`;
  },
});

function preserveUserLineBreaks(fragment: DocumentFragment) {
  for (const line of fragment.querySelectorAll(".whitespace-pre-wrap")) {
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (
        !node.parentElement?.closest("pre, code") &&
        node.textContent?.includes("\n")
      )
        nodes.push(node as Text);
    }
    for (const node of nodes) {
      const replacement = document.createDocumentFragment();
      for (const [index, text] of node.data.split(/\r?\n/).entries()) {
        if (index) replacement.append(document.createElement("br"));
        replacement.append(text);
      }
      node.replaceWith(replacement);
    }
  }
}

function convertMessage(html: string, user: boolean) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const fragment = template.content;
  fragment
    .querySelectorAll(
      'script, style, noscript, template, iframe, object, embed, svg, form, button, textarea, select, input:not([type="checkbox"]), [hidden], [inert], .sr-only, [data-testid^="copy-"], [data-testid="message-actions"], [data-export-equation]',
    )
    .forEach((element) => {
      element.remove();
    });

  for (const equation of fragment.querySelectorAll(".katex")) {
    const tex = equation.querySelector(
      'annotation[encoding="application/x-tex"]',
    )?.textContent;
    if (!tex) continue;
    const display = equation.closest(".katex-display");
    const replacement = document.createElement("span");
    replacement.setAttribute(
      "data-export-equation",
      display ? "block" : "inline",
    );
    replacement.textContent = tex;
    (display ?? equation).replaceWith(replacement);
  }
  fragment.querySelectorAll('[aria-hidden="true"]').forEach((element) => {
    element.remove();
  });
  for (const link of fragment.querySelectorAll("a[href]")) {
    const url = URL.parse(link.getAttribute("href") ?? "", CHATGPT_ORIGIN);
    if (!url || !["https:", "http:", "mailto:"].includes(url.protocol))
      link.removeAttribute("href");
    else link.setAttribute("href", url.href);
  }
  for (const media of fragment.querySelectorAll("img, video, audio")) {
    const label = media.getAttribute("alt") || media.getAttribute("aria-label");
    media.replaceWith(label ? ` [${label}] ` : " [Attachment] ");
  }
  for (const pre of fragment.querySelectorAll("pre")) {
    const code = pre.querySelector("code");
    if (code && pre.firstChild !== code) pre.replaceChildren(code);
  }
  convertTables(fragment);
  if (user) preserveUserLineBreaks(fragment);
  return converter.turndown(fragment);
}

export function convertConversation({ title, messages }: ChatgptSnapshot) {
  const parts = [`# ${converter.escape(title.replace(/\s+/g, " "))}`];
  for (const { role, html } of messages) {
    const body = convertMessage(html, role === "user");
    if (body)
      parts.push(`## ${role === "user" ? "You" : "ChatGPT"}\n\n${body}`);
  }
  if (parts.length === 1) throw Error("Empty conversation");
  return parts.join("\n\n---\n\n") + "\n";
}

export function markdownFilename(title: string) {
  const safe = title
    .replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const name = Array.from(safe)
    .slice(0, 60)
    .join("")
    .replace(/[. ]+$/, "");
  return `ChatGPT - ${name || "conversation"}.md`;
}
