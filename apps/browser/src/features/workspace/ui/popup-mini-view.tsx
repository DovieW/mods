import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { ModIcon } from "../../../ui/mod-icon";
import type { CommandId } from "../../../core/actions/catalog";
import type { ScreenshotLabelStyle } from "../../../core/clipboard/screenshot-label";
import type { PopupDiscardSource } from "../../../contracts/tab-discard";
import type { BookmarkScope } from "../../../contracts/quick-bookmark";
import { CHATGPT_ATTACHMENT_COMMAND } from "../../../contracts/chatgpt-screenshot";
import { PlaylistDurationCard } from "../../playlist-duration/public-ui";
import type { PopupData, PopupDiscardPreview } from "../adapters/popup-data";
import {
  popupTools,
  type PopupPresentation,
  type PopupTool,
} from "../domain/popup-tools";
import { popupIcons } from "./mod-icons";

type Actions = {
  command: (id: CommandId) => Promise<void>;
  options: (page: string, control?: string) => Promise<void>;
  bookmarks: (scope: BookmarkScope) => void;
  media: (
    type: "focus-tab" | "mute-tab" | "pause-tab",
    id: number,
  ) => Promise<void>;
  loadDiscard: (
    scope: PopupDiscardSource["scope"],
  ) => Promise<PopupDiscardPreview>;
  confirmDiscard: (preview: PopupDiscardPreview) => Promise<string>;
  setRdp: (enabled: boolean) => Promise<void>;
  setRecording: (recording: boolean) => Promise<void>;
  refreshPerformance: () => Promise<void>;
  setMiddleClick: (enabled: boolean, grant: boolean) => Promise<void>;
  open: (url: string) => Promise<unknown>;
};

function ScreenshotExample({ style }: { style: ScreenshotLabelStyle }) {
  const [vertical, horizontal] = style.screenshotLabelCorner.split("-");
  const placement = { [vertical ?? "bottom"]: 5, [horizontal ?? "right"]: 5 };
  const label = "example.com/article";
  return (
    <div className="mini-screenshot" aria-label="Screenshot label preview">
      <span>Sample screenshot</span>
      <code
        style={{
          ...placement,
          color: style.screenshotLabelTextColor,
          backgroundColor: style.screenshotLabelBackgroundColor,
          fontSize: Math.round((style.screenshotLabelFontSize || 20) * 0.55),
          padding: Math.round((style.screenshotLabelPadding || 8) * 0.55),
        }}
      >
        {label.length > style.screenshotLabelMaxLength
          ? label.slice(0, style.screenshotLabelMaxLength - 1) + "…"
          : label}
      </code>
    </div>
  );
}

const sampleDiscard: PopupDiscardPreview = {
  source: { id: 0, windowId: 0, scope: "window", url: "https://example.com/" },
  tabs: [
    {
      id: 1,
      windowId: 0,
      url: "https://example.com/notes",
      title: "Project notes",
    },
    {
      id: 2,
      windowId: 0,
      url: "https://example.com/news",
      title: "Weekly digest",
    },
  ],
};

const discardScopeLabels = {
  current: "the current tab",
  window: "this window",
  domain: "this domain",
  subdomains: "this domain and its subdomains",
  browser: "all windows",
};

const recorderLabels = {
  start: "Start recording",
  resume: "Resume recording",
  pause: "Pause recording",
};

export function PopupMiniView({
  id,
  data,
  mode,
  style,
  actions,
  tabId,
  sample = false,
  legacy = false,
}: {
  id: PopupTool;
  data: PopupData | undefined;
  mode: PopupPresentation;
  style: ScreenshotLabelStyle;
  actions?: Actions;
  tabId?: number | undefined;
  sample?: boolean;
  legacy?: boolean;
}) {
  const tool = popupTools[id];
  const body = useId();
  const [expanded, setExpanded] = useState(mode === "expanded");
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState("");
  const expandable =
    id === "tab-switching" ||
    id === "screenshot-tools" ||
    id === "middle-click-search" ||
    (id === "tab-discarder" && Boolean(data)) ||
    (id === "playlist-duration" && Boolean(data?.playlist)) ||
    Boolean(data?.recorderAction) ||
    Boolean(data?.details?.length) ||
    (data?.media?.length ?? 0) > 1;
  const Chevron = expanded ? ChevronDown : ChevronRight;
  useEffect(() => {
    setExpanded(mode === "expanded");
  }, [mode]);
  const open = (page = tool.page, control?: string) =>
    actions?.options(page, control) ?? Promise.resolve();
  const run = (command: CommandId) =>
    actions?.command(command) ?? Promise.resolve();
  if (legacy && (id === "rdp-tools" || id === "tab-discarder"))
    return (
      <button className="feature-link" onClick={() => void open()}>
        <span className="mod-label">
          <ModIcon name={popupIcons[id]} />
          {id === "rdp-tools"
            ? "RDP download helper settings"
            : "Tab Discarder"}
        </span>
      </button>
    );
  if (legacy && id === "playlist-duration" && data?.playlist)
    return (
      <PlaylistDurationCard
        target={data.playlist}
        tabId={tabId ?? -1}
        openPlaylist={actions?.open ?? (() => Promise.resolve())}
        example={sample}
      />
    );
  async function update(call: () => Promise<void> | undefined) {
    if (updating) return;
    setUpdating(true);
    setUpdateError("");
    try {
      await call();
    } catch (reason) {
      setUpdateError(
        reason instanceof Error
          ? reason.message
          : "Could not apply this change.",
      );
    } finally {
      setUpdating(false);
    }
  }
  const action = (label: string, call: () => unknown, disabled = false) => (
    <button
      type="button"
      disabled={disabled}
      onClick={() => {
        call();
      }}
    >
      {label}
    </button>
  );

  const controls = (() => {
    switch (id) {
      case "tab-switching":
        return (
          <>
            {action("Last active tab", () => run("switch-to-last-tab"))}
            {action("Older recent tab", () => run("walk-recent-tabs"))}
            {action("Newer recent tab", () => run("walk-recent-tabs-forward"))}
            {expanded && action("Switch windows", () => run("switch-windows"))}
          </>
        );
      case "full-page-screenshots":
        return (
          <>
            {action("Capture full page", () =>
              actions?.command("copy-full-page-screenshot"),
            )}
            {action("Fast full-page capture", () =>
              actions?.command("copy-full-page-fast"),
            )}
            {action("Scroll and stitch full page", () =>
              actions?.command("copy-full-page-scroll"),
            )}
          </>
        );
      case "screenshot-tools":
        return (
          <>
            {action("Copy with URL", () => run("copy-screenshot"))}
            {action("Copy without URL", () => run("copy-screenshot-plain"))}
            {action("Attach to ChatGPT", () => run(CHATGPT_ATTACHMENT_COMMAND))}
          </>
        );
      case "quick-bookmark":
        return (
          <>
            {action("Save bookmark", () => actions?.bookmarks("folders"))}
            {action("Open bookmark", () => actions?.bookmarks("bookmarks"))}
          </>
        );
      case "media-controls":
        return (
          <>
            {action("Mute all tabs", () => run("mute-all-tabs"))}
            {action("Pause all media", () => run("pause-all-tabs"))}
            {action(data?.mono ? "Restore tab audio" : "Play tab in mono", () =>
              run("toggle-tab-mono"),
            )}
          </>
        );
      case "tab-discarder":
        return <>{action("Open Tab Discarder", () => open())}</>;
      case "performance-monitor":
        return (
          <>
            {action("Profile current tab", () => run("profile-current-tab"))}
            {data?.recorderAction &&
              action(
                recorderLabels[data.recorderAction],
                () =>
                  void update(() =>
                    actions?.setRecording(data.recorderAction !== "pause"),
                  ),
                updating,
              )}
            {action("Open dashboard", () => run("open-performance"))}
            {expanded &&
              data?.recorderAction &&
              action(
                "Refresh readings",
                () => void update(() => actions?.refreshPerformance()),
                updating,
              )}
          </>
        );
      case "link-opening-rules":
        return (
          <>
            {action("Add rule for this site", () =>
              open(tool.page, "new-link-rule"),
            )}
            {action("Manage rules", () => open())}
          </>
        );
      case "middle-click-search": {
        const search = data?.middleClick;
        return (
          <>
            {search &&
              action(
                search.enabled
                  ? "Turn off search gesture"
                  : "Turn on search gesture",
                () =>
                  void update(() =>
                    actions?.setMiddleClick(!search.enabled, !search.granted),
                  ),
                updating,
              )}
            {search?.enabled &&
              !search.granted &&
              action(
                "Allow website access",
                () => void update(() => actions?.setMiddleClick(true, true)),
                updating,
              )}
            {expanded && action("Search settings", () => open())}
          </>
        );
      }
      case "unicode-domain-warning":
        return action("Warning settings", () => open());
      case "rdp-tools":
        return (
          <>
            {data?.rdpEnabled !== undefined &&
              action(
                data.rdpEnabled
                  ? "Turn off automatic download"
                  : "Turn on automatic download",
                () => void update(() => actions?.setRdp(!data.rdpEnabled)),
                updating,
              )}
            {action("RDP download helper settings", () => open())}
          </>
        );
      case "playlist-duration":
        return null;
    }
  })();

  return (
    <section
      className="popup-mini"
      aria-label={tool.label}
      data-popup-item={id}
    >
      <h2>
        {expandable ? (
          <button
            className="popup-mini-toggle"
            type="button"
            aria-expanded={expanded}
            aria-controls={body}
            onClick={() => {
              setExpanded((open) => !open);
            }}
          >
            <ModIcon name={popupIcons[id]} size={20} />
            {tool.label}
            <Chevron aria-hidden="true" size={14} />
          </button>
        ) : (
          <span className="popup-mini-title">
            <span className="mod-label">
              <ModIcon name={popupIcons[id]} size={20} />
              {tool.label}
            </span>
          </span>
        )}
      </h2>
      {data?.summary && (
        <p className="popup-mini-summary">
          <bdi>{data.summary}</bdi>
        </p>
      )}
      {!data && (
        <p className="muted" role="status">
          Loading…
        </p>
      )}
      <div id={body}>
        {expanded && !!data?.details?.length && (
          <ul className="popup-mini-details">
            {data.details.map((detail, index) => (
              <li key={index}>
                <bdi>{detail}</bdi>
              </li>
            ))}
          </ul>
        )}
        {id === "screenshot-tools" && expanded && (
          <ScreenshotExample style={style} />
        )}
        {id === "media-controls" && Boolean(data?.media?.length) && (
          <ul className="popup-mini-details">
            {data?.media?.slice(0, expanded ? undefined : 1).map((tab) => (
              <li className="popup-mini-audio" key={tab.id}>
                {action(tab.title, () => actions?.media("focus-tab", tab.id))}
                <button
                  type="button"
                  aria-label={`Pause ${tab.title}`}
                  onClick={() => void actions?.media("pause-tab", tab.id)}
                >
                  Pause
                </button>
                <button
                  type="button"
                  aria-label={`${tab.muted ? "Unmute" : "Mute"} ${tab.title}`}
                  onClick={() => void actions?.media("mute-tab", tab.id)}
                >
                  {tab.muted ? "Unmute" : "Mute"}
                </button>
              </li>
            ))}
          </ul>
        )}
        {id === "tab-discarder" && data && (
          <DiscardPreview
            actions={actions}
            host={data.host}
            expanded={expanded}
            sample={sample}
          />
        )}
        {id === "playlist-duration" && data?.playlist && (
          <PlaylistDurationCard
            target={data.playlist}
            tabId={tabId ?? -1}
            openPlaylist={actions?.open ?? (() => Promise.resolve())}
            showTitle={false}
            example={sample}
            expanded={expanded}
          />
        )}
        {controls && <div className="popup-mini-actions">{controls}</div>}
      </div>
      {updateError && (
        <p role="alert" className="error">
          {updateError}
        </p>
      )}
    </section>
  );
}

function DiscardPreview({
  actions,
  host,
  expanded,
  sample,
}: {
  actions: Actions | undefined;
  host: string | undefined;
  expanded: boolean;
  sample: boolean;
}) {
  const [preview, setPreview] = useState<PopupDiscardPreview | undefined>(
    sample && expanded ? sampleDiscard : undefined,
  );
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const [page, setPage] = useState(0);
  const reviewHeading = useRef<HTMLParagraphElement>(null);
  const scopeTrigger = useRef<HTMLButtonElement>(null);
  const step = 12;
  useEffect(() => {
    if (preview && !sample) reviewHeading.current?.focus();
  }, [preview, sample]);
  function closeReview() {
    setPreview(undefined);
    requestAnimationFrame(() => scopeTrigger.current?.focus());
  }
  async function load(scope: PopupDiscardSource["scope"]) {
    if (!actions) return;
    setBusy(true);
    setPreview(undefined);
    setResult("");
    setError("");
    setPage(0);
    try {
      setPreview(await actions.loadDiscard(scope));
    } catch {
      setError("Couldn’t preview these tabs. Try again.");
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!preview?.tabs.length || !actions) return;
    setBusy(true);
    setError("");
    try {
      setResult(await actions.confirmDiscard(preview));
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Couldn’t discard tabs.",
      );
    } finally {
      setBusy(false);
      closeReview();
    }
  }
  const scopeButton = (scope: PopupDiscardSource["scope"], label: string) => (
    <button
      type="button"
      disabled={busy}
      onClick={(event) => {
        scopeTrigger.current = event.currentTarget;
        void load(scope);
      }}
    >
      {label}
    </button>
  );
  return (
    <>
      <div hidden={Boolean(preview)}>
        <div className="popup-mini-actions">
          {scopeButton("window", "Discard in this window…")}
          {host && scopeButton("domain", `Discard from ${host}…`)}
          {expanded && host && scopeButton("current", "Discard current tab…")}
          {expanded &&
            host &&
            scopeButton("subdomains", "Discard domain and subdomains…")}
          {expanded && scopeButton("browser", "Discard across all windows…")}
        </div>
      </div>
      {preview && (
        <div
          className="popup-mini-confirm"
          onKeyDown={(event) => {
            if (event.key !== "Escape" || busy) return;
            event.preventDefault();
            closeReview();
          }}
        >
          <p ref={reviewHeading} tabIndex={-1}>
            {preview.tabs.length
              ? `Discard ${discardScopeLabels[preview.source.scope]}?`
              : "No eligible tabs"}
          </p>
          {preview.tabs.length > 0 && (
            <>
              <p className="muted">
                Discarded tabs stay open. Unsaved changes may be lost.
              </p>
              <ul className="popup-mini-details">
                {preview.tabs
                  .slice(page * step, (page + 1) * step)
                  .map((tab) => (
                    <li key={tab.id}>{tab.title}</li>
                  ))}
              </ul>
              {preview.tabs.length > step && (
                <div className="popup-mini-actions">
                  <button
                    type="button"
                    disabled={page === 0 || busy}
                    onClick={() => {
                      setPage(page - 1);
                    }}
                  >
                    Previous tabs
                  </button>
                  <button
                    type="button"
                    disabled={(page + 1) * step >= preview.tabs.length || busy}
                    onClick={() => {
                      setPage(page + 1);
                    }}
                  >
                    Next tabs
                  </button>
                </div>
              )}
            </>
          )}
          <div className="popup-mini-actions">
            {preview.tabs.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void confirm()}
              >
                Discard {preview.tabs.length}{" "}
                {preview.tabs.length === 1 ? "tab" : "tabs"}
              </button>
            )}
            <button type="button" disabled={busy} onClick={closeReview}>
              Cancel preview
            </button>
          </div>
        </div>
      )}
      {result && <p role="status">{result}</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </>
  );
}
