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
            setError("Could not read permissions from Chrome.");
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

  async function update(key: string, remove = false) {
    if (!snapshot || pending) return;
    setPending(key);
    setError("");
    setNotice("");
    try {
      const accepted = await (remove
        ? siteAccess.revoke(key, snapshot)
        : siteAccess.approve(key, snapshot));
      const request = ++revision.current;
      const next = await siteAccess.read(mediaEnabled, captureEnabled);
      if (request === revision.current) setSnapshot(next);
      if (!accepted)
        setNotice(
          "Chrome did not approve the change. Review the current permissions below.",
        );
      else if (remove && key === siteAccess.allSites) {
        const lost = affected(snapshot, key, next.origins);
        setNotice(
          "Removed broad site access. Individual grants and saved rules are preserved." +
            (lost.length
              ? " Affected features include " + lost.join(", ") + "."
              : ""),
        );
      } else setNotice(remove ? "Permission removed." : "Permissions updated.");
    } catch {
      setError(
        "Could not update permissions. Check Chrome’s extension settings.",
      );
    } finally {
      setPending("");
    }
  }

  if (!snapshot)
    return error ? (
      <p role="alert">{error}</p>
    ) : (
      <p role="status">Reading permissions…</p>
    );
  const keys = [siteAccess.allSites, ...siteAccess.optional];
  const allowed = (key: string) =>
    key === siteAccess.allSites
      ? snapshot.allSites
      : snapshot.granted.includes(key);
  const count = keys.filter(allowed).length;
  return (
    <>
      <div className="custom-row site-access-row">
        <div>
          <h3>Optional permissions</h3>
          <p className="muted">
            {count} of {keys.length} approved. “Approve all” requests access to
            all sites. Your mod settings stay the same.
          </p>
        </div>
        <button
          type="button"
          disabled={!!pending || count === keys.length}
          onClick={() => void update("all")}
        >
          {count === keys.length ? "All approved" : "Approve all"}
        </button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      <ul className="custom-list">
        {keys.map((key) => {
          const [name, description] = details[key] ?? [key, ""];
          const active = allowed(key);
          const action = active ? "Revoke" : "Approve";
          return (
            <li className="custom-row site-access-row" key={key}>
              <div>
                <strong>{name}</strong>
                <p className="muted">{description}</p>
              </div>
              <small>{active ? "Approved" : "Off"}</small>
              <button
                type="button"
                aria-label={action + " " + name}
                disabled={!!pending}
                onClick={() => void update(key, active)}
              >
                {action}
              </button>
            </li>
          );
        })}
      </ul>
      <h3>Required permissions</h3>
      <p className="muted">
        Chrome grants these when you install Browser Mods. They cannot be turned
        off individually here.
      </p>
      <ul className="custom-list">
        {siteAccess.required.map((key) => {
          const [name, description] = details[key] ?? [key, ""];
          return (
            <li key={key} className="custom-row site-access-row">
              <div>
                <strong>{name}</strong>
                <p className="muted">{description}</p>
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}

const details: Record<string, [string, string]> = {
  "<all_urls>": [
    "All sites",
    "Read and change data on all supported sites and allow ongoing screenshot access for AI Assistant. Manage individual sites in Chrome.",
  ],
  bookmarks: ["Bookmarks", "Read, add, edit and delete bookmarks and folders."],
  contextMenus: ["Context menus", "Add commands to the right-click menu."],
  downloads: [
    "Downloads",
    "Start and manage downloads and view download history.",
  ],
  history: ["Browsing history", "Read and change your browsing history."],
  identity: ["Identity", "Use Chrome’s sign-in flow to connect accounts."],
  idle: ["Idle detection", "Check when your device is idle or locked."],
  management: [
    "Extension management",
    "View installed extensions and manage their enabled state.",
  ],
  nativeMessaging: [
    "Native messaging",
    "Communicate with installed desktop helpers.",
  ],
  sessions: [
    "Sessions",
    "View recently closed tabs and windows, restore them and see synced sessions.",
  ],
  tabCapture: ["Tab capture", "Capture audio and video from a tab you select."],
  desktopCapture: [
    "Screen capture",
    "Choose a tab, window or screen to share with Meetings.",
  ],
  activeTab: [
    "Active tab",
    "Temporarily access the current tab when you invoke a command.",
  ],
  alarms: ["Alarms", "Schedule background tasks."],
  clipboardWrite: [
    "Clipboard writing",
    "Copy text and images to your clipboard.",
  ],
  debugger: [
    "Debugger",
    "Attach Chrome’s debugger to inspect and control tabs.",
  ],
  declarativeNetRequestWithHostAccess: [
    "Network rules",
    "Block or redirect requests on sites with access.",
  ],
  offscreen: [
    "Offscreen documents",
    "Run tasks such as clipboard processing in a hidden extension page.",
  ],
  scripting: ["Scripting", "Run scripts and apply styles on permitted pages."],
  sidePanel: ["Side panel", "Show Browser Mods alongside a page."],
  storage: ["Storage", "Save preferences and rules."],
  tabGroups: ["Tab groups", "Read and change tab groups."],
  tabs: ["Tabs", "Read tab titles and URLs across windows."],
};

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
            setError("Could not read permissions from Chrome.");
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
        <a href="#Permissions">Review permissions</a>
      </p>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
