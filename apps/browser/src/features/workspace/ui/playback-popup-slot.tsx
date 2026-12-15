import { useEffect, useRef, useState } from "react";
import type { Tab } from "../../../contracts/browser";
import {
  PlaybackPopup,
  readPlaybackPopup,
  watchPlaybackPopup,
} from "../../playback-speed/public-ui";
import { popupSource, watchPopupSource } from "../adapters/popup-data";

type PlaybackView = {
  source: Tab;
  data: NonNullable<Awaited<ReturnType<typeof readPlaybackPopup>>>;
};

export function PlaybackPopupSlot({
  onVisibility,
  openSettings,
}: {
  onVisibility: (visible: boolean) => void;
  openSettings: (tabId: number) => void;
}) {
  const [view, setView] = useState<PlaybackView>();
  const refreshView = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    let closed = false;
    let generation = 0;
    let watch: (() => void) | undefined;
    let source: Tab | undefined;

    const refresh = () => {
      const tab = source;
      if (!tab || closed) return;
      const revision = ++generation;
      void readPlaybackPopup(tab)
        .then((data) => {
          if (closed || revision !== generation) return;
          const visible =
            !!data && (data.state === "blocked" || data.players.length > 0);
          setView(visible ? { source: tab, data } : undefined);
          onVisibility(visible);
        })
        .catch(() => {
          if (!closed && revision === generation) {
            setView(undefined);
            onVisibility(false);
          }
        });
    };
    refreshView.current = refresh;
    const changeSource = () => {
      watch?.();
      source = undefined;
      setView(undefined);
      onVisibility(false);
      const revision = ++generation;
      void popupSource()
        .then((tab) => {
          if (
            closed ||
            revision !== generation ||
            !tab ||
            !/^https?:/.test(tab.url)
          )
            return;
          source = tab;
          refresh();
          watch = watchPlaybackPopup(tab.id, refresh);
        })
        .catch(() => {});
    };
    const unwatch = watchPopupSource(changeSource, true);
    changeSource();
    return () => {
      closed = true;
      refreshView.current = undefined;
      watch?.();
      unwatch();
      onVisibility(false);
    };
  }, [onVisibility]);
  if (!view) return null;
  return (
    <PlaybackPopup
      key={`${view.source.id}:${view.source.url}`}
      source={view.source}
      data={view.data}
      refresh={() => {
        refreshView.current?.();
      }}
      openSettings={() => {
        openSettings(view.source.id);
      }}
    />
  );
}
