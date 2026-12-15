import { useEffect, useRef, useState, type ReactNode } from "react";
import { explanationSections } from "./script-inventory";
import type { ScriptPage, ScriptScan } from "../adapters/inspect";
import { sha256 } from "../../../platform/crypto/sha256";
import {
  aiProviderOrigin,
  readExplanationProfile,
  watchAiProviderProfile,
  type AiProviderProfile,
} from "../../ai-provider/public";
import {
  readExplanation,
  recordExplanation,
} from "../adapters/explanation-cache";
import {
  readScriptSource,
  hasScriptAccess,
  requestScriptAccess,
  watchScriptPage,
  scriptOrigin,
  type ScriptRow,
} from "../adapters/script-source";

type Result = {
  facts?: string[];
  fingerprint?: string;
  length?: number;
  text?: string;
  cached?: boolean;
  error?: string;
  busy?: boolean;
};
type Request = { rows: ScriptRow[]; ai: boolean; origins: string[] };

export function useScriptExplanations(
  source: ScriptPage,
  scan: ScriptScan | undefined,
  cacheRevision: number,
) {
  const [profile, setProfile] = useState<AiProviderProfile>();
  const [results, setResults] = useState<Record<string, Result>>({});
  const [request, setRequest] = useState<Request>();
  const [running, setRunning] = useState(false);
  const [completed, setCompleted] = useState("");
  const active = useRef<AbortController | undefined>(undefined);
  const dialog = useRef<HTMLDialogElement>(null);
  const destination = profile?.desktop
    ? "Desktop Mods · " +
      profile.desktop.provider +
      " · " +
      profile.desktop.model
    : profile
      ? new URL(profile.settings.base).host
      : "";
  useEffect(() => {
    let live = true;
    let pending = 0;
    function refresh() {
      const generation = ++pending;
      void readExplanationProfile()
        .then((value) => {
          if (!live || generation !== pending) return;
          setProfile((previous) =>
            JSON.stringify(previous) === JSON.stringify(value)
              ? previous
              : value,
          );
        })
        .catch(() => {
          if (live && generation === pending)
            setCompleted("Could not load AI provider settings.");
        });
    }
    refresh();
    const stop = watchAiProviderProfile(refresh);
    return () => {
      live = false;
      stop();
    };
  }, []);

  useEffect(() => {
    setResults({});
    setCompleted("");
    setRequest(undefined);
    dialog.current?.close();
    const invalidate = () => {
      active.current?.abort();
    };
    const stop = watchScriptPage(source, invalidate);
    return () => {
      invalidate();
      stop();
    };
  }, [source.id, scan, profile, cacheRevision]);

  async function run(selected: ScriptRow[], ai: boolean) {
    if (!scan || !profile || active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setRunning(true);
    setCompleted("");
    let done = 0;
    let next = 0;
    let failed = 0;
    const fresh = new Map<string, Promise<{ text: string; cached: boolean }>>();
    const update = (row: ScriptRow, value: Result) => {
      if (!signal.aborted)
        setResults((previous) => ({
          ...previous,
          [row.id]: { ...previous[row.id], ...value },
        }));
    };
    const { id, settings } = profile;
    try {
      const { scriptEvidence } = await import("../domain/script-evidence");
      const client = ai
        ? await import("../adapters/explanation-provider")
        : undefined;
      const one = async (row: ScriptRow) => {
        update(row, { busy: true, error: "" });
        try {
          const { text, fingerprint } = await readScriptSource(
            source,
            scan.documentId,
            row,
            signal,
          );
          const facts = scriptEvidence(text);
          update(row, { facts, fingerprint, length: text.length });
          const key = await sha256(
            JSON.stringify([
              id,
              profile.desktop ?? settings,
              row.type,
              fingerprint,
              profile.desktop ? 2 : 1,
            ]),
          );
          const saved = source.incognito
            ? undefined
            : await readExplanation(key);
          if (saved) {
            update(row, { text: saved.text, cached: true });
            return;
          }
          if (!client) return;
          const provider = client;
          const make = async () => {
            const recent = source.incognito
              ? undefined
              : await readExplanation(key);
            if (recent) return { text: recent.text, cached: true };
            signal.throwIfAborted();
            const result = await provider.explainScript(
              profile,
              text,
              row.type,
              signal,
            );
            signal.throwIfAborted();
            if (!source.incognito)
              await recordExplanation({
                id: key,
                profile: id,
                text: result,
                time: Date.now(),
              });
            return { text: result, cached: false };
          };
          let pending = fresh.get(key);
          if (!pending) {
            pending = navigator.locks.request(
              `mods-explanation-${key}`,
              { signal },
              make,
            );
            fresh.set(key, pending);
          }
          update(row, await pending);
        } catch (reason) {
          failed++;
          update(row, {
            error:
              reason instanceof Error
                ? reason.message
                : "Could not read or explain this script.",
          });
        } finally {
          done++;
          update(row, { busy: false });
          if (!signal.aborted)
            setCompleted(
              done < selected.length
                ? `Analyzing ${done} of ${selected.length}…`
                : `${done - failed} ${ai ? "explained" : "analyzed locally"}${failed ? ` · ${failed} failed` : ""}`,
            );
        }
      };
      const work = async () => {
        while (!signal.aborted && next < selected.length) {
          const row = selected[next++];
          if (row) await one(row);
        }
      };
      await Promise.all([work(), work()]);
    } catch {
      if (!signal.aborted) setCompleted("Could not start script analysis.");
    } finally {
      if (active.current === controller) {
        active.current = undefined;
        setRunning(false);
        if (signal.aborted) {
          setResults((previous) =>
            Object.fromEntries(
              Object.entries(previous).map(([id, value]) => [
                id,
                { ...value, busy: false },
              ]),
            ),
          );
          setCompleted("Script analysis stopped.");
        }
      }
    }
  }

  async function prepare(selected: ScriptRow[], ai: boolean) {
    if (!profile || running || !selected.length) return;
    const targets = new Set(
      selected.flatMap((row) =>
        row.type === "external" ? [scriptOrigin(row.url)] : [],
      ),
    );
    if (ai && profile.desktop && source.incognito) {
      setCompleted("Desktop explanations are unavailable in private tabs.");
      return;
    }
    if (ai && !profile.desktop)
      targets.add(aiProviderOrigin(profile.settings.base));
    const origins = (
      await Promise.all(
        [...targets].map(async (origin) =>
          (await hasScriptAccess(origin)) ? "" : origin,
        ),
      )
    ).filter(Boolean);
    if (origins.length || (ai && selected.length > 1)) {
      setRequest({ rows: selected, ai, origins });
      dialog.current?.showModal();
    } else {
      await run(selected, ai);
    }
  }
  function start(selected: ScriptRow[], ai: boolean) {
    void prepare(selected, ai).catch(() => {
      setCompleted("Could not check script or provider access.");
    });
  }

  return {
    running,
    profile,
    results,
    destination,
    start,
    completed,
    ready: Boolean(profile),
    cancel: () => active.current?.abort(),
    review: (
      <dialog ref={dialog} aria-label="Review script analysis">
        <p>
          {request?.ai
            ? `Send script code to ${destination}. This can make up to ${request.rows.length} AI requests.`
            : "Retrieve the script source for local analysis."}
        </p>
        {request?.origins.length ? (
          <p>Chrome will ask for access to {request.origins.join(", ")}.</p>
        ) : null}
        <div className="settings-actions">
          <button type="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              if (!request) return;
              const permission = request.origins.length
                ? requestScriptAccess(request.origins)
                : Promise.resolve(true);
              dialog.current?.close();
              void permission
                .catch(() => false)
                .then(async (granted) => {
                  if (granted) await run(request.rows, request.ai);
                  else setCompleted("Site access was declined.");
                });
            }}
          >
            {request?.ai ? "Explain with AI" : "Get source"}
          </button>
        </div>
      </dialog>
    ),
  };
}

export function ScriptDetails({
  row,
  result,

  start,
  disabled,
  children,
}: {
  row: ScriptRow;
  result: Result | undefined;

  start: (rows: ScriptRow[], ai: boolean) => void;
  disabled: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <div className="settings-actions script-item-actions">
        {children}
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            start([row], true);
          }}
        >
          Explain with AI
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            start([row], false);
          }}
        >
          Analyze locally
        </button>
      </div>
      {result?.error && (
        <p className="error" role="alert">
          {result.error}
        </p>
      )}
      {result?.text && (
        <section className="script-answer">
          <h4>{result.cached ? "Saved AI explanation" : "AI explanation"}</h4>
          {explanationSections(result.text).map(({ label, text }, index) => (
            <div key={index}>
              {label && <strong>{label}</strong>}
              <p>{text}</p>
            </div>
          ))}
        </section>
      )}
      {result?.facts && (
        <section className="script-facts">
          <h4>Local findings</h4>
          <ul>
            {result.facts.map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
