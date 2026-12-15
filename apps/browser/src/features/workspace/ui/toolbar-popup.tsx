import { Command } from "lucide-react";
import type { BookmarkScope } from "../../../contracts/quick-bookmark";
import { useEffect, useRef, useState } from "react";
import { commands, type CommandId } from "../../../core/actions/catalog";
import { shortCommandLabel } from "../../../ui/shortcut-labels";
import { ModIcon } from "../../../ui/mod-icon";
import type { Tab } from "../../../contracts/browser";
import type { PopupData } from "../adapters/popup-data";
import {
  isPopupTool,
  isContextualTool,
  popupPresentation,
  popupToolSection,
  type PopupTool,
} from "../domain/popup-tools";
import type { WorkspacePort } from "../adapters/browser";
import { actionSection, type Preferences } from "../domain/preferences";
import { optionsHash } from "./model";
import { commandIcons } from "./mod-icons";
import { SettingsButtons } from "./settings-buttons";
import { WorkspaceBrand } from "./workspace-brand";
import { commandErrorMessage } from "../../../core/actions/errors";

type LiveModule = typeof import("../adapters/popup-data");
type MiniViewModule = typeof import("./popup-mini-view");
const emptyViews: PopupTool[] = [];

export function ToolbarPopup({
  port,
  showPalette,
}: {
  port: WorkspacePort;
  showPalette: (scope?: BookmarkScope) => void;
}) {
  const [prefs, setPrefs] = useState<Preferences>();
  const [context, setContext] = useState<{ source: Tab | undefined }>();
  const source = context?.source;
  const [module, setModule] = useState<LiveModule>();
  const [miniView, setMiniView] = useState<MiniViewModule>();
  const MiniView = miniView?.PopupMiniView;
  const [views, setViews] = useState<
    Partial<Record<PopupTool, PopupData | null>>
  >({});
  const viewSession = useRef<
    | {
        load: (id: PopupTool) => Promise<void>;
        signal: AbortSignal;
      }
    | undefined
  >(undefined);
  const [playbackEnabled, setPlaybackEnabled] = useState(false);
  const [playbackVisible, setPlaybackVisible] = useState(false);
  const [playbackSlot, setPlaybackSlot] =
    useState<typeof import("./playback-popup-slot")>();
  const PlaybackPopupSlot = playbackSlot?.PlaybackPopupSlot;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const help = (error: unknown) => {
    setError(
      error instanceof Error
        ? error.message
        : "Could not complete this action.",
    );
  };

  useEffect(() => {
    let active = true;
    const load = () =>
      void port
        .readPreferences()
        .then((value) => {
          if (active) setPrefs(value);
        })
        .catch((error: unknown) => {
          if (active) help(error);
        });
    load();
    const unwatch = port.watchPreferences(load);
    return () => {
      active = false;
      unwatch();
    };
  }, [port]);

  const ready = Boolean(prefs);
  const mediaEnabled = ready && !prefs?.disabled.includes("Media");
  useEffect(() => {
    if (!mediaEnabled) return;
    return port.watchPlaybackAvailability(setPlaybackEnabled);
  }, [port, mediaEnabled]);
  useEffect(() => {
    if (!playbackEnabled || !mediaEnabled) return;
    let disposed = false;
    void import("./playback-popup-slot")
      .then((view) => {
        if (!disposed) setPlaybackSlot(view);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [playbackEnabled, mediaEnabled]);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    const idle = requestIdleCallback(
      () => {
        void port
          .error()
          .then((last) => {
            if (active && last) setError(commandErrorMessage(last.code));
          })
          .catch(() => {});
      },
      { timeout: 300 },
    );
    return () => {
      active = false;
      cancelIdleCallback(idle);
    };
  }, [port, ready]);

  const activeViews =
    prefs?.popupItems
      .filter(isPopupTool)
      .filter((id) => !prefs.disabled.includes(popupToolSection(id) ?? "")) ??
    emptyViews;
  const signature = activeViews.join(",");
  const hasViews = Boolean(signature);
  const contextReady = Boolean(context);
  useEffect(() => {
    if (!hasViews) {
      setContext(undefined);
      return;
    }
    let active = true;
    let dispose: (() => void) | undefined;
    async function connect() {
      const [client, view] = await Promise.all([
        import("../adapters/popup-data"),
        import("./popup-mini-view"),
      ]);
      if (!active) return;
      setModule(client);
      setMiniView(view);
      let generation = 0;
      const read = () => {
        const current = ++generation;
        void client
          .popupSource()
          .then((tab) => {
            if (active && current === generation) setContext({ source: tab });
          })
          .catch(() => {
            if (active && current === generation)
              setContext({ source: undefined });
          });
      };
      dispose = client.watchPopupSource(read);
      read();
    }
    void connect().catch((error: unknown) => {
      if (active) help(error);
    });
    return () => {
      active = false;
      dispose?.();
    };
  }, [hasViews]);
  const sourceKey = source
    ? JSON.stringify([
        source.id,
        source.windowId,
        source.url,
        source.pendingUrl ?? "",
      ])
    : "";
  useEffect(() => {
    if (!module || !signature || !contextReady) {
      setViews({});
      return;
    }
    const controller = new AbortController();
    setViews({});
    const ids = signature.split(",").filter(isPopupTool);
    const load = (id: PopupTool) =>
      module
        .loadPopupData(id, source, controller.signal)
        .then((view) => {
          if (!controller.signal.aborted)
            setViews((previous) => ({ ...previous, [id]: view ?? null }));
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setViews((previous) => ({
              ...previous,
              [id]: { summary: "This view could not load" },
            }));
        });
    viewSession.current = { load, signal: controller.signal };
    ids.forEach((id) => {
      void load(id);
    });
    const unwatch = ids.includes("media-controls")
      ? module.watchPopupAudio(() => {
          void load("media-controls");
        })
      : undefined;
    return () => {
      viewSession.current = undefined;
      unwatch?.();
      controller.abort();
    };
  }, [module, signature, sourceKey, contextReady]);

  const items =
    prefs?.popupItems.filter((id) =>
      isPopupTool(id)
        ? !prefs.disabled.includes(popupToolSection(id) ?? "") &&
          views[id] !== null
        : !prefs.disabled.includes(actionSection(id)),
    ) ?? [];
  const contextPending = activeViews.some(
    (id) => isContextualTool(id) && views[id] === undefined,
  );
  const hasVisibleItem = items.some(
    (id) => !isPopupTool(id) || !isContextualTool(id) || views[id],
  );
  function withSource() {
    if (!module || !source) throw Error("Open a regular browser tab first.");
    return { client: module, tab: source };
  }
  async function openOptions(page?: string, control?: string) {
    await port.openOptions(page ? optionsHash(page, control) : "", source?.id);
    window.close();
  }
  async function activate(id: CommandId) {
    if (id === "save-bookmark" || id === "open-bookmark") {
      showPalette(id === "save-bookmark" ? "folders" : "bookmarks");
      return;
    }
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await port.run(id, source?.incognito ? undefined : source?.windowId);
      if (id !== "pin-tab" && id !== "toggle-collapse-groups") window.close();
    } catch (error) {
      help(error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="popup-workspace">
      <header className="workspace-toolbar popup-toolbar">
        <WorkspaceBrand />
        <div className="popup-header-actions">
          <button
            className="workspace-icon-button"
            title="Command palette"
            aria-label="Command palette"
            onClick={() => {
              showPalette();
            }}
          >
            <Command aria-hidden="true" />
          </button>
          {ready && (hasVisibleItem || !contextPending) && (
            <SettingsButtons
              openSidePanel={() => {
                void activate("open-assistant");
              }}
              openOptions={() => {
                void openOptions().catch(help);
              }}
              openChromeDetails={() => {
                void port
                  .openChromeDetails(source?.id)
                  .then(() => {
                    window.close();
                  })
                  .catch(help);
              }}
            />
          )}
        </div>
      </header>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {ready && (
        <main
          className="action-pane curated-popup"
          aria-label="Toolbar popup items"
        >
          {playbackEnabled && mediaEnabled && PlaybackPopupSlot && (
            <PlaybackPopupSlot
              onVisibility={setPlaybackVisible}
              openSettings={(tabId) => {
                void port
                  .openOptions(optionsHash("Playback Speed"), tabId)
                  .then(() => {
                    window.close();
                  })
                  .catch(help);
              }}
            />
          )}
          {!hasVisibleItem && !contextPending && !playbackVisible && (
            <section className="popup-empty">
              <h1>
                {prefs?.popupItems.length
                  ? "No actions for this tab"
                  : "Make this popup yours"}
              </h1>
              <p className="muted">
                {prefs?.popupItems.length
                  ? "Choose Command palette to find other actions, or customize the items shown here."
                  : "Add the actions you use often. Open Command palette to try an action now."}
              </p>
              <button
                type="button"
                onClick={() => {
                  void openOptions("Toolbar popup").catch(help);
                }}
              >
                Customize popup
              </button>
            </section>
          )}
          {items.map((id) => {
            if (prefs && isPopupTool(id)) {
              if (!MiniView || (isContextualTool(id) && !views[id]))
                return null;
              const legacy = prefs.popupModes[id] === undefined;
              return (
                <MiniView
                  key={`${id}:${sourceKey}`}
                  id={id}
                  data={views[id] ?? undefined}
                  style={prefs}
                  mode={popupPresentation(id, prefs.popupModes)}
                  legacy={legacy}
                  tabId={source?.id}
                  actions={{
                    command: activate,
                    options: (page, control) =>
                      openOptions(page, control).catch(help),
                    bookmarks: showPalette,
                    open: port.open,
                    media: async (type, id) => {
                      try {
                        const { client, tab } = withSource();
                        await client.mediaAction(tab, type, id);
                        if (type === "focus-tab") window.close();
                      } catch (error) {
                        help(error);
                      }
                    },
                    loadDiscard: async (scope) => {
                      const { client, tab } = withSource();
                      return client.previewDiscard(tab, scope);
                    },
                    confirmDiscard: async (preview) => {
                      const { client } = withSource();
                      const result = await client.confirmDiscard(preview);
                      void viewSession.current?.load("tab-discarder");
                      return result;
                    },
                    setRdp: async (enabled) => {
                      const { client, tab } = withSource();
                      await client.updateRdp(tab, enabled);
                      await viewSession.current?.load("rdp-tools");
                    },
                    setMiddleClick: async (enabled, grant) => {
                      if (!module) return;
                      await module.setMiddleClick(enabled, grant);
                      await viewSession.current?.load("middle-click-search");
                    },
                    setRecording: async (recording) => {
                      const { client, tab } = withSource();
                      const session = viewSession.current;
                      if (!session) return;
                      await client.updateRecorder(
                        tab,
                        recording,
                        session.signal,
                      );
                      if (!session.signal.aborted)
                        await session.load("performance-monitor");
                    },
                    refreshPerformance: async () => {
                      await viewSession.current?.load("performance-monitor");
                    },
                  }}
                />
              );
            }
            const command = id as CommandId;
            return (
              <button
                className="shortcut-item result"
                key={id}
                disabled={busy}
                onClick={() => void activate(command)}
              >
                <span className="mod-label">
                  <ModIcon name={commandIcons[command]} />
                  {shortCommandLabel({
                    name: id,
                    description: commands[command].description,
                  })}
                </span>
              </button>
            );
          })}
        </main>
      )}
    </div>
  );
}
