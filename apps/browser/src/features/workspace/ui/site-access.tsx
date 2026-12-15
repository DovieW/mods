import { useEffect, useRef, useState } from "react";
import {
  hostPermissionCovered,
  hostPermissionsOverlap,
} from "../../../core/rules/host-permissions";
import { siteAccess, type SiteAccessSnapshot } from "../adapters/site-access";

function supports(grants: string[], requirement: readonly string[]) {
  return requirement.every((scope) => hostPermissionCovered(grants, scope));
}

function affected(
  snapshot: SiteAccessSnapshot,
  origin: string,
  remaining?: string[],
) {
  return snapshot.uses.flatMap(({ name, requirements }) =>
    requirements.some(
      (requirement) =>
        requirement.some((scope) => hostPermissionsOverlap(origin, scope)) &&
        supports(snapshot.origins, requirement) &&
        (!remaining || !supports(remaining, requirement)),
    )
      ? [name]
      : [],
  );
}

export function SiteAccess({
  mediaEnabled,
  captureEnabled,
}: {
  mediaEnabled: boolean;
  captureEnabled: boolean;
}) {
  const [snapshot, setSnapshot] = useState<SiteAccessSnapshot>();
  const [pending, setPending] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const revision = useRef(0);
  useEffect(() => {
    function refresh() {
      const request = ++revision.current;
      void siteAccess.read(mediaEnabled, captureEnabled).then(
        (value) => {
          if (request === revision.current) {
            setSnapshot(value);
            setError("");
          }
        },
        () => {
          if (request === revision.current)
            setError("Could not read site access from Chrome.");
        },
      );
    }
    refresh();
    const unwatch = siteAccess.watch(refresh);
    window.addEventListener("focus", refresh);
    return () => {
      revision.current++;
      unwatch();
      window.removeEventListener("focus", refresh);
    };
  }, [mediaEnabled, captureEnabled]);

  async function revoke(origin: string) {
    if (!snapshot || pending) return;
    setPending(origin);
    setError("");
    setNotice("");
    try {
      const outcome = await siteAccess.revoke(origin);
      const request = ++revision.current;
      const next = await siteAccess.read(mediaEnabled, captureEnabled);
      if (request === revision.current) setSnapshot(next);
      const losesAccess = affected(snapshot, origin, next.origins);
      if (next.origins.includes(origin))
        setNotice(`Chrome kept site access for ${origin}.`);
      else if (outcome.stillAllowed)
        setNotice(`Another grant still provides access to ${origin}.`);
      else if (!outcome.removed)
        setNotice(
          `Chrome reports that access to ${origin} is already unavailable.`,
        );
      else
        setNotice(
          `Revoked site access for ${origin}.` +
            (losesAccess.length
              ? ` Affected features include ${losesAccess.join(", ")}.`
              : ""),
        );
    } catch {
      setError("Could not update site access in Chrome.");
    } finally {
      setPending("");
    }
  }

  return (
    <>
      <h3>All sites</h3>
      <p className="muted">
        Allow Browser Mods to read and change data on all sites. This includes
        ongoing screenshot access for AI Assistant. Access to HTTP and HTTPS
        pages alone does not cover screenshots.
      </p>
      {snapshot &&
        (snapshot.origins.includes("<all_urls>") ? (
          <p>All sites access granted</p>
        ) : (
          <button
            type="button"
            disabled={!!pending}
            onClick={() => {
              setPending("all");
              setError("");
              setNotice("");
              void siteAccess
                .allowAll()
                .then(
                  (ok) => {
                    if (!ok) setError("Chrome declined all-sites access.");
                  },
                  () => {
                    setError("Could not request all-sites access.");
                  },
                )
                .finally(() => {
                  setPending("");
                });
            }}
          >
            Grant access to all sites
          </button>
        ))}
      <p>Revoking a grant can pause the listed features.</p>
      {snapshot ? (
        snapshot.origins.length ? (
          <ul className="custom-list">
            {snapshot.origins.map((origin) => {
              const uses = affected(snapshot, origin);
              return (
                <li className="custom-row site-access-row" key={origin}>
                  <div>
                    <strong>{origin}</strong>
                    <p className="muted">
                      {uses.length
                        ? uses.join(" · ")
                        : "Available to tools that request site access"}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={!!pending}
                    aria-label={`Revoke access for ${origin}`}
                    onClick={() => void revoke(origin)}
                  >
                    {pending === origin ? "Revoking…" : "Revoke"}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p>No optional site access granted.</p>
        )
      ) : (
        !error && <p role="status">Reading site access…</p>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

export function PageMarkdownAccess() {
  const [allowed, setAllowed] = useState<boolean>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  useEffect(() => {
    let generation = 0;
    function refresh() {
      const current = ++generation;
      void siteAccess.markdownAllowed().then(
        (value) => {
          if (current === generation) {
            setAllowed(value);
            setError("");
          }
        },
        () => {
          if (current === generation)
            setError("Could not read site access from Chrome.");
        },
      );
    }
    refresh();
    const unwatch = siteAccess.watch(refresh);
    return () => {
      generation++;
      unwatch();
    };
  }, []);
  async function grant() {
    setPending(true);
    setError("");
    try {
      if (await siteAccess.allowPageMarkdown()) setAllowed(true);
      else setError("Chrome site access was declined.");
    } catch {
      setError("Could not grant site access in Chrome.");
    } finally {
      setPending(false);
    }
  }
  return (
    <section
      className="workflow-settings"
      id="page-markdown-access"
      tabIndex={-1}
    >
      <p>
        Chrome grants access to all websites. This command reads highlighted
        tabs when you copy them as Markdown.
      </p>
      {allowed ? (
        <p role="status">
          Multi-tab Markdown copy can now read web pages you select.
        </p>
      ) : (
        <button
          type="button"
          disabled={pending || allowed === undefined}
          onClick={() => void grant()}
        >
          Allow multi-tab Markdown copy
        </button>
      )}
      <p>
        <a href="#Site%20access">Review site access</a>
      </p>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
