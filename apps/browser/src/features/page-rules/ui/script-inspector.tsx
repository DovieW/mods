import { useEffect, useMemo, useRef, useState } from "react";
import { matchesScope } from "../../../core/rules/scope";
import { Ban, ChevronRight, CodeXml, FileCode2, Search } from "lucide-react";
import { explanationSections, scriptInventory } from "./script-inventory";
import { Select } from "../../../ui/select";
import {
  literalMatchers,
  matchingExcerpt,
  type Excerpt,
} from "../domain/script-search";
import {
  ScriptAiSearch,
  ScriptExcerpt,
  useScriptSearch,
} from "./script-search";
import { Input } from "../../../ui/input";
import {
  inspectScripts,
  reloadScriptPage,
  type ScriptPage,
  type ScriptScan,
} from "../adapters/inspect";
import { pageRulesOptions } from "../adapters/options";
import type { PageRule } from "../domain/rules";

import { ScriptSourceView } from "./script-source-view";
import { ScriptDetails, useScriptExplanations } from "./script-explanations";

type Inspection =
  | { state: "access-needed" }
  | { state: "ready"; scan: ScriptScan }
  | { state: "failed"; message: string };

async function readScripts(
  source: ScriptPage,
  grant = false,
): Promise<Inspection> {
  try {
    const scan = await inspectScripts(source, grant);
    return scan ? { state: "ready", scan } : { state: "access-needed" };
  } catch (error) {
    return {
      state: "failed",
      message:
        error instanceof Error ? error.message : "Could not scan the tab.",
    };
  }
}

export function ScriptInspector({
  source,
  activeRules,
  editScriptScope,
  cacheRevision,
  reloadWithRules,
}: {
  source: ScriptPage;
  activeRules: PageRule[] | undefined;
  editScriptScope: (url: string, name: string) => void;
  cacheRevision: number;
  reloadWithRules: (() => Promise<void>) | undefined;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [inspection, setInspection] = useState<Inspection>();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const page = new URL(source.url);
  const blocked = new Set(
    activeRules
      ?.filter(
        (rule) => rule.action === "block-script" && matchesScope(rule, page),
      )
      .map((rule) => rule.detail),
  );
  const [scope, setScope] = useState("Details");
  const [site, setSite] = useState("All");
  const [method, setMethod] = useState("All");
  const [statusFilter, setStatusFilter] = useState("All");
  const [evidence, setEvidence] = useState<Excerpt>();
  const jump = useRef<HTMLButtonElement>(null);
  const [jumpId, setJumpId] = useState("");
  const scan = inspection?.state === "ready" ? inspection.scan : undefined;
  const [kind, setKind] = useState<"All" | "Inline" | "External">("All");
  const [selected, setSelected] = useState("");
  const [pageIndex, setPageIndex] = useState(0);
  const inventory = useMemo(
    () => (scan ? scriptInventory(scan, page.origin) : []),
    [scan, page.origin],
  );
  const explanations = useScriptExplanations(source, scan, cacheRevision);
  const search = useScriptSearch(source, scan, explanations.profile);
  useEffect(() => {
    if (search.stale) setEvidence(undefined);
  }, [search.stale]);
  const terms = useMemo(() => literalMatchers(query), [query]);
  const sites = [...new Set(inventory.map(({ site }) => site))].sort();
  const methods = [
    ...new Set(inventory.flatMap(({ discovery }) => discovery)),
  ].sort();
  const matches = inventory.flatMap((item) => {
    const { row, name, origin, description } = item;
    if (kind !== "All" && row.type !== kind.toLowerCase()) return [];
    if (site !== "All" && item.site !== site) return [];
    if (method !== "All" && !item.discovery.includes(method)) return [];
    if (
      statusFilter !== "All" &&
      (row.type !== "external" ||
        blocked.has(row.id) !== (statusFilter === "Blocked"))
    )
      return [];
    const result = explanations.results[row.id];
    const metadata = [
      name,
      origin,
      description,
      row.id,
      row.fingerprint,
      result?.text,
      result?.fingerprint,
      result?.error && `Failed ${result.error}`,
      blocked.has(row.id) ? "Blocked" : "",
      ...(result?.facts ?? []),
    ]
      .filter(Boolean)
      .join(" ");
    const text = scope === "Details" ? undefined : search.read?.(row.id);
    const snippet = text ? matchingExcerpt(text, terms) : undefined;
    if (
      terms.length &&
      !snippet &&
      (scope === "Source" || !terms.every((term) => term.test(metadata)))
    )
      return [];
    if (!terms.length && scope === "Source" && !text) return [];
    return [{ ...item, snippet }];
  });
  function clearFilters() {
    setQuery("");
    setKind("All");
    setScope("Details");
    setSite("All");
    setMethod("All");
    setStatusFilter("All");
    setPageIndex(0);
  }
  function reveal(id: string, snippet?: Excerpt) {
    clearFilters();
    setSelected(id);
    setEvidence(snippet);
    setPageIndex(
      Math.floor(inventory.findIndex((item) => item.row.id === id) / pageSize),
    );
    setJumpId(id);
  }
  useEffect(() => {
    if (!jumpId) return;
    jump.current?.focus();
    jump.current?.scrollIntoView({ block: "nearest" });
    setJumpId("");
  }, [jumpId]);
  const pageSize = 12;
  const lastPage = Math.max(0, Math.ceil(matches.length / pageSize) - 1);
  const offset = Math.min(pageIndex, lastPage) * pageSize;
  const needsAccess = inspection?.state === "access-needed";

  useEffect(() => {
    let live = true;
    heading.current?.focus();
    void readScripts(source).then((result) => {
      if (live) setInspection(result);
    });
    return () => {
      live = false;
    };
  }, [source]);

  async function act(task: () => Promise<void>) {
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await task();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not complete this action.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="script-inspector" aria-labelledby="page-scripts">
      <header className="script-heading">
        <div>
          <h2 id="page-scripts" ref={heading} tabIndex={-1}>
            Page scripts
          </h2>
          <span className="muted">{page.host}</span>
        </div>
        {inspection && (
          <div className="settings-actions">
            <button
              type="button"
              disabled={busy || explanations.running}
              onClick={() =>
                void act(async () => {
                  setInspection(undefined);
                  clearFilters();
                  setSelected("");
                  setEvidence(undefined);
                  setInspection(await readScripts(source, needsAccess));
                })
              }
            >
              {needsAccess ? "Allow access and scan" : "Scan again"}
            </button>
            {(scan || reloadWithRules) && (
              <button
                type="button"
                disabled={busy || explanations.running}
                onClick={() =>
                  void act(async () => {
                    if (reloadWithRules) await reloadWithRules();
                    else await reloadScriptPage(source);
                    setNotice("Reload requested in the original tab.");
                  })
                }
              >
                {reloadWithRules ? "Reload with rules" : "Reload tab"}
              </button>
            )}
          </div>
        )}
      </header>
      {!inspection && <p role="status">Scanning the original tab…</p>}
      {needsAccess && <p>Allow site access to see the scripts on this page.</p>}
      {scan && (
        <>
          <div className="script-tools">
            <div className="script-kinds" role="group" aria-label="Script type">
              {(["All", "Inline", "External"] as const).map((type) => (
                <button
                  key={type}
                  type="button"
                  aria-pressed={kind === type}
                  onClick={() => {
                    setKind(type);
                    setPageIndex(0);
                  }}
                >
                  {type}{" "}
                  <span>
                    {type === "All"
                      ? inventory.length
                      : type === "Inline"
                        ? scan.inline.length
                        : scan.urls.length}
                  </span>
                </button>
              ))}
            </div>
            <label className="script-search">
              <Search size={15} aria-hidden="true" />
              <Input
                type="search"
                maxLength={500}
                aria-label="Filter scripts"
                placeholder="Find a script or explanation…"
                value={query}
                onChange={(event) => {
                  setQuery(event.currentTarget.value);
                  setPageIndex(0);
                }}
              />
            </label>
          </div>
          <div className="script-search-filters">
            {(
              [
                ["Search in", scope, ["Details", "Source", "Both"], setScope],
                ["Script origin", site, ["All", ...sites], setSite],
                ["Discovery", method, ["All", ...methods], setMethod],
                [
                  "Block status",
                  statusFilter,
                  ["All", "Blocked", "Unblocked"],
                  setStatusFilter,
                ],
              ] as const
            ).map(([label, value, options, set]) => (
              <label className="field" key={label}>
                {label}
                <Select
                  aria-label={label}
                  value={value}
                  options={options.map((option) => [option, option])}
                  onValueChange={(next) => {
                    set(next);
                    setPageIndex(0);
                  }}
                />
              </label>
            ))}
          </div>
          <div className="script-batch">
            <span role="status">
              {matches.length} of {inventory.length} scripts
            </span>
            <button type="button" onClick={clearFilters}>
              Clear filters
            </button>
            <button
              type="button"
              disabled={
                Boolean(search.busy) || !search.ready || !inventory.length
              }
              onClick={() => {
                if (scope === "Details") setScope("Both");
                setPageIndex(0);
                search.indexSources(inventory);
              }}
            >
              Search source
            </button>
            {!!search.hosts.length && (
              <button
                type="button"
                disabled={Boolean(search.busy)}
                onClick={() => {
                  search.indexSources(inventory, true);
                }}
              >
                Allow script hosts ({search.hosts.length})
              </button>
            )}
            {search.busy && (
              <button type="button" onClick={search.cancel}>
                Cancel search
              </button>
            )}
            <span role="status">
              {search.busy === "source"
                ? "Indexing source… "
                : search.busy === "ai"
                  ? "Searching with AI… "
                  : ""}
              {search.coverage
                ? `${search.coverage.indexed} of ${inventory.length} indexed · ${search.coverage.inaccessible} inaccessible · ${search.coverage.failed} failed · ${search.coverage.limited} size-limited`
                : ""}
              {search.message}
            </span>
          </div>
          {search.stale && (
            <p role="status">
              The original page or its site access changed. Scan again to search
              source or use AI Search.
            </p>
          )}
          {search.error && (
            <p role="alert" className="error script-search-error">
              {search.error}
            </p>
          )}
          <ScriptAiSearch
            profile={explanations.profile}
            search={search}
            count={inventory.length}
            run={(question) => {
              search.ask(
                question,
                inventory.map((item) => ({
                  ...item,
                  blocked: blocked.has(item.row.id),
                  facts: explanations.results[item.row.id]?.facts,
                })),
              );
            }}
            reveal={reveal}
          />
          <div className="script-batch">
            <button
              type="button"
              disabled={
                !explanations.ready || !inventory.length || explanations.running
              }
              onClick={() => {
                explanations.start(
                  inventory.map((item) => item.row),
                  true,
                );
              }}
            >
              Explain all
            </button>
            {explanations.running && (
              <button type="button" onClick={explanations.cancel}>
                Cancel analysis
              </button>
            )}
            {explanations.destination && (
              <small className="muted">
                AI sends script code to{" "}
                <a
                  href={
                    explanations.profile?.desktop
                      ? "#Page%20rules%7Cdesktop-explanations"
                      : "#AI%20provider"
                  }
                  title="AI provider settings"
                >
                  {explanations.destination}
                </a>
              </small>
            )}
            <span role="status">{explanations.completed}</span>
          </div>
          {explanations.review}
          {matches.length > 0 ? (
            <ul className="script-list" aria-label="Scripts">
              {matches
                .slice(offset, offset + pageSize)
                .map(({ row, name, description, origin, snippet }) => {
                  const result = explanations.results[row.id];
                  const open = row.id === selected;
                  const isBlocked =
                    row.type === "external" && blocked.has(row.url);
                  const status = result?.busy
                    ? "Analyzing…"
                    : result?.error
                      ? "Failed"
                      : result?.text
                        ? "Explained"
                        : result?.facts
                          ? "Analyzed"
                          : "";
                  const sections = result?.text
                    ? explanationSections(result.text)
                    : [];
                  const preview =
                    sections.find((section) => section.label === "Purpose")
                      ?.text || sections[0]?.text;
                  const fingerprint = result?.fingerprint || row.fingerprint;
                  const visibleExcerpt = evidence ?? snippet;
                  return (
                    <li
                      key={row.id}
                      className={open ? "script-item is-open" : "script-item"}
                    >
                      <div className="script-row">
                        <button
                          className="script-toggle"
                          type="button"
                          ref={jumpId === row.id ? jump : undefined}
                          aria-expanded={open}
                          onClick={() => {
                            setSelected(open ? "" : row.id);
                            setEvidence(undefined);
                          }}
                        >
                          {row.type === "inline" ? (
                            <CodeXml size={17} aria-hidden="true" />
                          ) : (
                            <FileCode2 size={17} aria-hidden="true" />
                          )}
                          <span className="script-identity">
                            <strong>{name}</strong>
                            <small>{open ? origin : preview || origin}</small>
                          </span>
                          <span
                            className={
                              result?.error
                                ? "error script-state"
                                : "script-state"
                            }
                          >
                            {[snippet && "Source match", status]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                          <ChevronRight
                            size={15}
                            className="script-chevron"
                            aria-hidden="true"
                          />
                        </button>
                        {row.type === "external" && (
                          <button
                            className="script-row-block"
                            type="button"
                            disabled={busy || !activeRules || search.stale}
                            aria-label={`${isBlocked ? "Edit block scope for" : "Block script"} ${name}`}
                            onClick={() => {
                              editScriptScope(row.url, name);
                            }}
                          >
                            <Ban size={13} aria-hidden="true" />
                            {isBlocked
                              ? "Blocked · Edit scope"
                              : "Block script…"}
                          </button>
                        )}
                      </div>
                      {open && (
                        <div className="script-body">
                          <p className="script-origin">{description}</p>
                          {visibleExcerpt && (
                            <ScriptExcerpt snippet={visibleExcerpt} />
                          )}
                          <ScriptDetails
                            row={row}
                            result={result}
                            start={explanations.start}
                            disabled={
                              !explanations.ready || explanations.running
                            }
                          >
                            <ScriptSourceView
                              key={scan.documentId}
                              page={source}
                              documentId={scan.documentId}
                              row={row}
                              name={name}
                              stale={search.stale}
                            />
                          </ScriptDetails>
                          <details className="script-source">
                            <summary>Source details</summary>
                            {row.type === "external" && <p>{row.url}</p>}
                            {row.type === "external" &&
                              result?.length !== undefined && (
                                <p>
                                  Fetched copy ·{" "}
                                  {result.length.toLocaleString()} characters
                                </p>
                              )}
                            <p>
                              {fingerprint
                                ? `SHA-256 ${fingerprint}`
                                : "Fingerprint unavailable"}
                            </p>
                          </details>
                          {row.type === "external" ? (
                            <div className="settings-actions script-block">
                              <button
                                type="button"
                                aria-label={`${isBlocked ? "Blocked" : "Block"} ${row.url}`}
                                disabled={busy || !activeRules || isBlocked}
                                onClick={() =>
                                  void act(async () => {
                                    await pageRulesOptions.blockScript(
                                      source,
                                      row.url,
                                      name,
                                    );
                                    setNotice(
                                      `Blocked ${name}. Reload the tab to apply.`,
                                    );
                                  })
                                }
                              >
                                {isBlocked ? "Blocked" : "Block on this domain"}
                              </button>
                              <small className="muted">
                                On {page.hostname} and its subdomains
                              </small>
                            </div>
                          ) : (
                            <div className="script-inline-info">
                              <p className="muted">
                                This inline script is embedded in the document.
                                Blocking a script requires its own URL.
                              </p>
                              {!!scan.urls.length && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    clearFilters();
                                    setKind("External");
                                    setSelected("");
                                    setEvidence(undefined);
                                  }}
                                >
                                  Show external scripts
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
            </ul>
          ) : (
            <p role="status">
              {inventory.length
                ? "No scripts match these filters."
                : "No scripts found on this page."}
            </p>
          )}
          {lastPage > 0 && (
            <nav className="script-pages" aria-label="Script list pages">
              <button
                type="button"
                disabled={!offset}
                onClick={() => {
                  setPageIndex(offset / pageSize - 1);
                }}
              >
                Previous
              </button>
              <span>
                {offset + 1}–{Math.min(offset + pageSize, matches.length)} of{" "}
                {matches.length}
              </span>
              <button
                type="button"
                disabled={offset / pageSize >= lastPage}
                onClick={() => {
                  setPageIndex(offset / pageSize + 1);
                }}
              >
                Next
              </button>
            </nav>
          )}
          {scan.inlineCount > scan.inline.length && (
            <p className="muted">
              Showing the first {scan.inline.length} of {scan.inlineCount}{" "}
              inline scripts.
            </p>
          )}
          {scan.externalTruncated && (
            <p className="muted">
              Showing the first {scan.urls.length} external script URLs.
            </p>
          )}
        </>
      )}
      <div role="status">{notice}</div>
      {(error || inspection?.state === "failed") && (
        <p className="error" role="alert">
          {error || (inspection?.state === "failed" ? inspection.message : "")}
        </p>
      )}
    </section>
  );
}
