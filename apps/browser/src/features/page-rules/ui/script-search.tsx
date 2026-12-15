import { useEffect, useMemo, useRef, useState } from "react";
import { Input } from "../../../ui/input";
import {
  aiProviderOrigin,
  type AiProviderProfile,
} from "../../ai-provider/public";
import type { ScriptPage, ScriptScan } from "../adapters/inspect";
import { createScriptIndex } from "../adapters/script-index";
import {
  requestScriptAccess,
  watchScriptPage,
  watchScriptAccess,
} from "../adapters/script-source";
import {
  searchScriptsWithAi,
  type ScriptAiResults,
} from "../adapters/script-ai-search";
import type { Excerpt } from "../domain/script-search";
import type { InventoryItem } from "./script-inventory";

export function ScriptExcerpt({ snippet }: { snippet: Excerpt }) {
  return (
    <figure className="script-source-match">
      <figcaption>
        Line {snippet.line} · Character {snippet.offset + 1}
      </figcaption>
      <pre>
        <code>{snippet.text}</code>
      </pre>
    </figure>
  );
}

type Candidate = InventoryItem & {
  blocked: boolean;
  facts?: string[] | undefined;
};

export function useScriptSearch(
  page: ScriptPage,
  scan: ScriptScan | undefined,
  profile: AiProviderProfile | undefined,
) {
  const [stale, setStale] = useState<ScriptScan>();
  const index = useMemo(
    () =>
      (scan && scan !== stale && createScriptIndex(page, scan)) || undefined,
    [page, scan, stale],
  );
  const active = useRef<AbortController | undefined>(undefined);
  const [busy, setBusy] = useState<"source" | "ai">();
  const [hosts, setHosts] = useState<string[]>([]);
  const [coverage, setCoverage] =
    useState<ReturnType<NonNullable<typeof index>["coverage"]>>();
  const [answer, setAnswer] = useState<ScriptAiResults>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    setHosts([]);
    setCoverage(undefined);
    setMessage("");
    setError("");
    return () => active.current?.abort();
  }, [index]);
  useEffect(() => {
    setAnswer(undefined);
    return () => active.current?.abort();
  }, [profile, index]);
  useEffect(() => {
    const invalidate = () => {
      active.current?.abort();
      setStale(scan);
    };
    const stopPage = watchScriptPage(page, invalidate);
    const stopAccess = watchScriptAccess(invalidate);
    return () => {
      stopPage();
      stopAccess();
    };
  }, [page, scan]);

  async function run(
    mode: "source" | "ai",
    task: (signal: AbortSignal) => Promise<void>,
  ) {
    if (!index || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(mode);
    setError("");
    setMessage("");
    try {
      await task(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error ? cause.message : "Script search failed.",
        );
    } finally {
      if (active.current === controller) {
        active.current = undefined;
        setBusy(undefined);
      }
    }
  }
  function indexSources(items: InventoryItem[], grant = false) {
    if (!index || active.current) return;
    const permission = grant
      ? requestScriptAccess(hosts)
      : Promise.resolve(true);
    void run("source", async (signal) => {
      if (!(await permission)) setMessage("Script host access was declined.");
      else if (grant) index.retryInaccessible();
      signal.throwIfAborted();
      const rows = items.map((item) => item.row);
      const missing = await index.searchHosts(rows);
      signal.throwIfAborted();
      setHosts(missing);
      await index.scanAll(rows, signal, () => {
        setCoverage(index.coverage());
      });
    });
  }
  function ask(query: string, items: Candidate[]) {
    if (!profile || !index || active.current || !query.trim()) return;
    // Keep the optional provider grant tied to the user submitting the query.
    const allowed = requestScriptAccess([
      aiProviderOrigin(profile.settings.base),
    ]);
    void run("ai", async (signal) => {
      setAnswer(undefined);
      if (!(await allowed)) throw Error("Provider access was declined.");
      const deadline = AbortSignal.timeout(240_000);
      try {
        const result = await searchScriptsWithAi(
          profile,
          query.trim(),
          items,
          index,
          AbortSignal.any([signal, deadline]),
        );
        signal.throwIfAborted();
        setCoverage(index.coverage());
        setAnswer(result);
      } catch (cause) {
        if (deadline.aborted)
          throw Error("AI Search timed out. Try a narrower question.");
        throw cause;
      }
    });
  }
  return {
    ready: Boolean(index),
    stale: Boolean(scan && stale === scan),
    read: index?.read,
    busy,
    coverage,
    hosts,
    answer,
    message,
    error,
    indexSources,
    ask,
    cancel: () => {
      active.current?.abort();
      setMessage("Search cancelled.");
    },
  };
}

export function ScriptAiSearch({
  profile,
  search,
  count,
  run,
  reveal,
}: {
  profile: AiProviderProfile | undefined;
  search: ReturnType<typeof useScriptSearch>;
  count: number;
  run: (query: string) => void;
  reveal: (id: string, snippet?: Excerpt) => void;
}) {
  const [query, setQuery] = useState("");
  return (
    <details className="script-ai">
      <summary>AI Search</summary>
      {profile ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            run(query);
          }}
        >
          <label className="field">
            Ask about the scripts on this page
            <Input
              value={query}
              maxLength={500}
              required
              onChange={(event) => {
                setQuery(event.currentTarget.value);
              }}
              placeholder="Which scripts wrap fetch?"
            />
          </label>
          <p className="muted">
            Searches all {count} scripts in this scan. Your question, script
            metadata, and matching excerpts may be sent to{" "}
            <a href="#AI%20provider">{new URL(profile.settings.base).host}</a>.
          </p>
          <button
            type="submit"
            disabled={
              Boolean(search.busy) || !search.ready || !query.trim() || !count
            }
          >
            Search with AI
          </button>
        </form>
      ) : (
        <p>
          Configure a model in <a href="#AI%20provider">AI provider</a> to use
          AI Search.
        </p>
      )}
      {search.answer && (
        <section aria-label="AI Search results">
          <p>{search.answer.summary}</p>
          {search.answer.limited && (
            <p className="muted">
              Search reached its investigation budget. The answer uses the
              evidence collected so far.
            </p>
          )}
          <ol className="script-ai-results">
            {search.answer.matches.map((result) => (
              <li key={result.rowId}>
                <button
                  type="button"
                  onClick={() => {
                    reveal(result.rowId);
                  }}
                >
                  {result.name}
                </button>
                <p>
                  {result.inference || !result.evidence.length
                    ? "Inference"
                    : "Source evidence"}{" "}
                  · {result.reason}
                </p>
                {result.evidence.map((snippet, i) => (
                  <button
                    type="button"
                    key={i}
                    onClick={() => {
                      reveal(result.rowId, snippet);
                    }}
                  >
                    View evidence at character {snippet.offset + 1}
                  </button>
                ))}
              </li>
            ))}
          </ol>
        </section>
      )}
    </details>
  );
}
