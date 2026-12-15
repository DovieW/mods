import {
  readScriptSource,
  ScriptSourceLimitError,
  hasScriptAccess,
  scriptOrigin,
  type ScriptRow,
} from "./script-source";
import type { ScriptPage, ScriptScan } from "./inspect";

type Entry =
  | { state: "indexed"; text: string }
  | { state: "inaccessible" | "failed" | "limited" };

export function createScriptIndex(page: ScriptPage, scan: ScriptScan) {
  const entries = new Map<string, Entry>();
  let remaining = 16 * 1024 * 1024;
  async function index(row: ScriptRow, signal: AbortSignal) {
    const cached = entries.get(row.id);
    if (cached) return cached;
    signal.throwIfAborted();
    let entry: Entry;
    try {
      if (remaining <= 0) entry = { state: "limited" };
      else if (
        row.type === "external" &&
        !(await hasScriptAccess(scriptOrigin(row.url)))
      )
        entry = { state: "inaccessible" };
      else {
        const { text } = await readScriptSource(
          page,
          scan.documentId,
          row,
          signal,
        );
        const bytes = text.length * 2;
        if (bytes > remaining) entry = { state: "limited" };
        else {
          remaining -= bytes;
          entry = { state: "indexed", text };
        }
      }
    } catch (error) {
      signal.throwIfAborted();
      entry = {
        state: error instanceof ScriptSourceLimitError ? "limited" : "failed",
      };
    }
    signal.throwIfAborted();
    entries.set(row.id, entry);
    return entry;
  }
  function read(id: string) {
    const entry = entries.get(id);
    return entry?.state === "indexed" ? entry.text : undefined;
  }
  function coverage() {
    const counts = { indexed: 0, inaccessible: 0, failed: 0, limited: 0 };
    for (const entry of entries.values()) counts[entry.state]++;
    return counts;
  }
  async function searchHosts(rows: ScriptRow[]) {
    const origins = new Set(
      rows.flatMap((row) =>
        row.type === "external" ? [scriptOrigin(row.url)] : [],
      ),
    );
    const access = await Promise.all(
      [...origins].map(
        async (origin) => [origin, await hasScriptAccess(origin)] as const,
      ),
    );
    return access.filter(([, allowed]) => !allowed).map(([origin]) => origin);
  }
  async function scanAll(
    rows: ScriptRow[],
    signal: AbortSignal,
    progress: () => void,
  ) {
    let next = 0;
    async function work() {
      while (next < rows.length) {
        signal.throwIfAborted();
        const row = rows[next++];
        if (row) await index(row, signal);
        progress();
      }
    }
    await Promise.all([work(), work()]);
  }
  return {
    index,
    read,
    coverage,
    scanAll,
    searchHosts,
    retryInaccessible() {
      for (const [id, entry] of entries)
        if (entry.state === "inaccessible") entries.delete(id);
    },
  };
}

export type ScriptIndex = ReturnType<typeof createScriptIndex>;
