import { webmcpBridge } from "../domain/tools";

type Tool = {
  name?: unknown;
  description?: unknown;
  inputSchema?: unknown;
  origin?: unknown;
};
type Context = EventTarget & { getTools?: () => Promise<Tool[]> };

function schemaText(schema: unknown) {
  if (typeof schema === "string") return schema.slice(0, 6000);
  if (!schema || typeof schema !== "object") return "";
  let budget = 300;
  try {
    return JSON.stringify(
      schema,
      (_key, value: unknown) => (--budget > 0 ? value : undefined),
      2,
    ).slice(0, 6000);
  } catch {
    return "";
  }
}

export function watchNativeTools() {
  const context =
    (document as unknown as { modelContext?: Context }).modelContext ??
    (navigator as unknown as { modelContext?: Context }).modelContext;
  if (typeof context?.getTools !== "function") return;
  const getTools = context.getTools.bind(context);
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  let inFlight = false;
  let dirty = false;
  const shorten = (value: unknown, limit: number) =>
    typeof value === "string" ? value.slice(0, limit) : "";

  const live = () => !signal.aborted;

  async function refresh() {
    if (inFlight) {
      dirty = true;
      return;
    }
    if (!live()) return;
    inFlight = true;
    try {
      const tools = await getTools();
      if (live()) {
        const metadata = tools.slice(0, 32).flatMap((value) => {
          const name = shorten(value.name, 200);
          return name
            ? [
                {
                  name,
                  description: shorten(value.description, 1000),
                  origin: shorten(value.origin, 300),
                  inputs: schemaText(value.inputSchema),
                },
              ]
            : [];
        });
        window.postMessage({ type: webmcpBridge, metadata }, location.origin);
      }
    } catch {
      // The site's tool registry can become unavailable during navigation.
    } finally {
      inFlight = false;
      if (dirty) {
        dirty = false;
        void refresh();
      }
    }
  }
  window.addEventListener(
    "message",
    (event: MessageEvent<unknown>) => {
      if (event.source !== window || event.origin !== location.origin) return;
      if (event.data === `${webmcpBridge}:read`) void refresh();
      if (event.data === `${webmcpBridge}:close`) lifecycle.abort();
    },
    { signal },
  );
  context.addEventListener(
    "toolchange",
    () => {
      void refresh();
    },
    { signal },
  );
  window.addEventListener(
    "pagehide",
    (event) => {
      if (!event.persisted) lifecycle.abort();
    },
    { signal },
  );
  void refresh();
}
