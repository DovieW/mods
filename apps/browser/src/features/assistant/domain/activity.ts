import type { ToolResult } from "./tools";

type Entry = {
  name: string;
  description: string;
  access: "read" | "routine" | "review";
};
const labels: Record<string, string> = {
  python_run: "Process tab content in offline Python",
  python_list: "Find saved Python scripts for this site",
  page_dom: "Inspect the structure of the page",
  page_document: "Read the document outline",
  page_markdown: "Read the cleaned page as Markdown",
  page_elements: "Find visible controls and content",
  page_info: "Check the active document",
  page_element: "Inspect a single element",
  page_text: "Read the visible text",
  page_table_rows: "Read table rows",
  page_selection: "Read the selected text",
  page_set_filter: "Set a filter to the requested state",
  page_submit_search: "Submit the search or filter form",
  page_click_button: "Activate the selected button",
  page_fill_draft: "Fill a text field",
  page_select_option: "Choose a menu option",
  page_wait: "Wait for the page to settle",
  page_playwright: "Use Desktop Mods to interact with one control",
  page_screenshot: "Capture the visible page",
  workflow_list: "Find saved steps for this site",
  workflow_run: "Reuse verified steps with fresh page references",
  page_devtools_command: "Run a reviewed debugger command",
  page_devtools_inspect: "Inspect this tab using Chrome DevTools",
  browser_list_tabs: "Find tabs in the permitted scope",
};
const reasons: [RegExp, string][] = [
  [/declined|denied/i, "Declined. No action was taken."],
  [
    /manual|hand off|sign.in|authentication|passkey|password|security (key|prompt)/i,
    "This step needs you to take over in Chrome.",
  ],
  [
    /not available|unavailable|not connected|not installed/i,
    "The selected tool or page is unavailable.",
  ],
  [
    /changed|stale|detached|replaced|no longer/i,
    "The page or target changed. Inspect it again.",
  ],
  [
    /access|permission|disabled|outside/i,
    "Check the tool and site access settings.",
  ],
  [/larg(e|er)|limit|budget/i, "The request exceeded a size or usage limit."],
  [/invalid|missing|argument/i, "The request was missing valid input."],
  [
    /time[do]?\s*out|timeout/i,
    "The operation timed out. Check the page before retrying.",
  ],
  [
    /ambiguous|multiple|match|not found/i,
    "Could not identify one matching control.",
  ],
];
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};

export const activityFailure = (message: string) =>
  reasons.find(([pattern]) => pattern.test(message))?.[1] ??
  "Could not confirm completion. Check the page before retrying.";

// Tool payloads can contain form text, signed links, code and private page data.
// Describe intent and counts using known field types. Never stringify a payload.
export function activityDetail(
  entry: Entry,
  args: unknown,
  hostFor: (tab: string) => string | undefined,
  result?: ToolResult | "review",
) {
  const input = record(args);
  const host = typeof input.tab === "string" ? hostFor(input.tab) : undefined;
  const parts = [
    labels[entry.name] ??
      entry.description
        .split(/[.!?]\s/)[0]
        ?.slice(0, 120)
        .replace(/\.$/, ""),
  ];
  if (host) parts.push(host);
  if (entry.name === "python_run") {
    parts.push(input.format === "html" ? "Clean HTML" : "Markdown");
    if (input.saved) parts.push("Reusing a script");
  }
  if (
    entry.name === "page_elements" &&
    typeof input.category === "string" &&
    [
      "headings",
      "links",
      "images",
      "buttons",
      "fields",
      "tables",
      "options",
      "sections",
    ].includes(input.category)
  )
    parts.push(input.category);
  if (
    entry.name === "page_playwright" &&
    typeof input.action === "string" &&
    ["click", "hover", "scroll_into_view", "wait_visible"].includes(
      input.action,
    )
  )
    parts.push(input.action.replaceAll("_", " "));
  if (result === "review") parts.push("Waiting for your approval");
  else if (result && !result.ok) parts.push(activityFailure(result.error));
  else if (result) {
    const data = record(result.data);
    if (
      typeof data.control === "string" &&
      /^(send|order|place order|buy|publish|post|share|delete|search|find|show more|apply filters|filter|sort|next page|remove|save)$/.test(
        data.control,
      )
    )
      parts.push("“" + data.control + "”");
    if (data.reviewed === true) parts.push("Approved once");
    const items = [
      result.data,
      data.items,
      data.rows,
      data.tabs,
      data.results,
      data.workflows,
      data.steps,
      data.options,
    ].find(Array.isArray);
    if (entry.name === "workflow_run" && items)
      parts.push(`${items.length} steps completed`);
    else if (typeof data.checked === "boolean")
      parts.push(data.checked ? "Filter on" : "Filter off");
    else if (items)
      parts.push(
        `${items.length} ${items.length === 1 ? "item" : "items"}${data.next != null ? " · more available" : ""}`,
      );
    else if (typeof data.output === "string")
      parts.push(
        data.output.length.toLocaleString() +
          " characters returned" +
          (data.truncated ? " (truncated)" : ""),
      );
    else if (typeof data.text === "string" || typeof data.markdown === "string")
      parts.push(
        String(data.text ?? data.markdown).length.toLocaleString() +
          " characters",
      );
    else if (data.submitted || data.clicked)
      parts.push("Action sent. Verify the result on the page.");
    else if (data.filled) parts.push("Field filled");
    else if (data.cleared) parts.push("Cleared");
    else if (result.imageUrl) parts.push("Image captured");
    else parts.push("Completed");
    const stored = record(data.workflow).storage;
    if (stored === "synced") parts.push("Steps saved to Chrome Sync");
    if (stored === "local") parts.push("Steps saved locally");
    if (stored === "pending") parts.push("Steps saved locally. Sync pending.");
  } else
    parts.push(
      entry.access === "read"
        ? "Reading"
        : entry.access === "review"
          ? "Checking the action"
          : "Running",
    );
  return parts.filter(Boolean).join(" · ");
}
