import { toolMetadata } from "../domain/tools";

export function showWebmcpPanel() {
  const summary = document.querySelector("#summary");
  const list = document.querySelector("#tools");
  if (!summary || !list) return;
  let revision = 0;
  let visible = !window.frameElement?.hasAttribute("hidden");

  async function refresh() {
    const current = ++revision;
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    const raw: unknown =
      !tab || tab.id === undefined || tab.incognito
        ? []
        : await chrome.tabs
            .sendMessage(tab.id, "mods.webmcp.read", { frameId: 0 })
            .catch(() => []);
    if (current !== revision || !summary || !list) return;
    const result = toolMetadata.safeParse(raw);
    const tools = result.success ? result.data : [];
    list.replaceChildren();
    summary.textContent = tools.length
      ? `${tools.length} tool${tools.length === 1 ? "" : "s"} on this page`
      : "No tools are available on the active page.";
    for (const tool of tools) {
      const item = document.createElement("section");
      const name = document.createElement("h2");
      const description = document.createElement("p");
      name.textContent = tool.name;
      description.textContent = tool.description;
      item.append(name, description);
      if (tool.origin) {
        const origin = document.createElement("p");
        origin.className = "muted";
        origin.textContent = tool.origin;
        item.append(origin);
      }
      if (tool.inputs) {
        const details = document.createElement("details");
        const label = document.createElement("summary");
        const json = document.createElement("pre");
        label.textContent = "Inputs";
        json.textContent = tool.inputs;
        details.append(label, json);
        item.append(details);
      }
      list.append(item);
    }
  }
  function update() {
    if (!visible) return;
    void refresh().catch(() => {
      if (summary) summary.textContent = "Could not read WebMCP tools.";
    });
  }
  function tabUpdated(
    _id: number,
    changes: Parameters<
      Parameters<typeof chrome.tabs.onUpdated.addListener>[0]
    >[1],
    tab: chrome.tabs.Tab,
  ) {
    if (tab.active && (changes.url || changes.status === "complete")) update();
  }
  function visibility(e: MessageEvent<unknown>) {
    if (e.source !== window.parent || e.origin !== location.origin) return;
    if (e.data === "mods.panel.pause") {
      visible = false;
      revision++;
    }
    if (e.data === "mods.panel.show" && !visible) {
      visible = true;
      update();
    }
  }
  window.addEventListener("message", visibility);
  chrome.tabs.onActivated.addListener(update);
  chrome.tabs.onUpdated.addListener(tabUpdated);
  document.querySelector("button")?.addEventListener("click", update);
  window.addEventListener(
    "pagehide",
    () => {
      window.removeEventListener("message", visibility);
      chrome.tabs.onActivated.removeListener(update);
      chrome.tabs.onUpdated.removeListener(tabUpdated);
    },
    { once: true },
  );
  update();
}
