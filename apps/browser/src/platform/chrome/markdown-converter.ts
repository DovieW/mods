import TurndownService from "turndown";
import { strikethrough, tables, taskListItems } from "turndown-plugin-gfm";

export function createMarkdownConverter() {
  const converter = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
  });
  converter.use([tables, strikethrough, taskListItems]);
  converter.addRule("tableCell", {
    filter: ["th", "td"],
    replacement(content, node) {
      const prefix =
        node.parentElement?.firstElementChild === node ? "| " : " ";
      return (
        prefix +
        content.replaceAll("|", "\\|").replace(/\s*\n\s*/g, "<br>") +
        " |"
      );
    },
  });
  return converter;
}

export function convertTables(fragment: ParentNode) {
  for (const table of fragment.querySelectorAll("table")) {
    const first = table.rows.item(0);
    if (!first) table.replaceWith(table.caption?.textContent ?? "");
    else if (first.parentElement?.tagName !== "THEAD")
      table.createTHead().append(first);
  }
}
