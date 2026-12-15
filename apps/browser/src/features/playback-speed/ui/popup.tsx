import { useRef, useState } from "react";
import { Minus, Plus, RotateCcw, Rewind, FastForward } from "lucide-react";
import type { Tab } from "../../../contracts/browser";
import type { PlaybackAction } from "../../../contracts/playback-speed";
import { ModIcon } from "../../../ui/mod-icon";
import {
  allowPlaybackSite,
  applyPlaybackAction,
  excludePlaybackSite,
  type readPlaybackPopup,
} from "../adapters/popup";

type Data = NonNullable<Awaited<ReturnType<typeof readPlaybackPopup>>>;

export function PlaybackPopup({
  source,
  data,
  refresh,
  openSettings,
}: {
  source: Tab;
  data: Data;
  refresh: () => void;
  openSettings: () => void;
}) {
  const [selection, setSelection] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const running = useRef(false);
  const players = data.state === "eligible" ? data.players : [];
  const targetId = (player: (typeof players)[number]) =>
    `${player.documentId}:${player.id}`;
  const selected =
    players.find((player) => targetId(player) === selection) ?? players[0];

  async function update(effect: () => Promise<unknown>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setNotice("");
    try {
      if ((await effect()) === false)
        setNotice("This player can’t make that change now.");
      refresh();
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "Playback controls could not complete the action.",
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const run = (action: PlaybackAction) => {
    if (selected)
      void update(() => applyPlaybackAction(source, selected, action));
  };

  return (
    <section className="popup-mini playback-popup" aria-label="Playback Speed">
      <div className="playback-heading">
        <strong>
          <ModIcon name="playback-speed" /> Playback Speed
        </strong>
        {selected && (
          <output aria-label="Current playback speed">{selected.rate}×</output>
        )}
      </div>
      {data.state === "eligible" && selected && (
        <>
          {players.length > 1 && (
            <div role="group" aria-label="Player" className="playback-buttons">
              {players.map((player, index) => (
                <button
                  key={targetId(player)}
                  title={player.playing ? "Playing" : "Paused"}
                  aria-pressed={targetId(player) === targetId(selected)}
                  onClick={() => {
                    setSelection(targetId(player));
                  }}
                >
                  {player.kind} {index + 1}
                </button>
              ))}
            </div>
          )}
          <div
            className="playback-buttons"
            aria-label="Playback controls"
            role="group"
          >
            <button
              type="button"
              aria-label="Decrease speed"
              title={`Decrease by ${data.settings.rateStep}×`}
              disabled={busy || !selected.rateAdjustable}
              onClick={() => {
                run("slower");
              }}
            >
              <Minus />
            </button>
            <button
              type="button"
              aria-label="Increase speed"
              title={`Increase by ${data.settings.rateStep}×`}
              disabled={busy || !selected.rateAdjustable}
              onClick={() => {
                run("faster");
              }}
            >
              <Plus />
            </button>
            <button
              type="button"
              aria-label="Reset to 1×"
              title="Reset to 1×"
              disabled={busy || !selected.rateAdjustable}
              onClick={() => {
                run("reset");
              }}
            >
              <RotateCcw />
            </button>
            <button
              type="button"
              aria-label={`Seek backward ${data.settings.seekStep} seconds`}
              title={`Back ${data.settings.seekStep} s`}
              disabled={busy || !selected.seekable}
              onClick={() => {
                run("rewind");
              }}
            >
              <Rewind />
            </button>
            <button
              type="button"
              aria-label={`Seek forward ${data.settings.seekStep} seconds`}
              title={`Forward ${data.settings.seekStep} s`}
              disabled={busy || !selected.seekable}
              onClick={() => {
                run("advance");
              }}
            >
              <FastForward />
            </button>
            <button
              type="button"
              aria-label={`Toggle preferred speed ${data.settings.preferred}×`}
              disabled={busy || !selected.rateAdjustable}
              aria-pressed={selected.rate === data.settings.preferred}
              onClick={() => {
                run("preferred");
              }}
            >
              Preferred
            </button>
          </div>
          {data.settings.presets.length > 0 && (
            <div
              className="playback-buttons"
              aria-label="Speed presets"
              role="group"
            >
              {data.settings.presets.map((rate) => (
                <button
                  type="button"
                  key={rate}
                  aria-pressed={selected.rate === rate}
                  disabled={busy || !selected.rateAdjustable}
                  onClick={() => {
                    run({ rate });
                  }}
                >
                  {rate}×
                </button>
              ))}
            </div>
          )}
        </>
      )}
      <div className="playback-buttons">
        {!source.incognito &&
          (data.state === "blocked" ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void update(() => allowPlaybackSite(source))}
            >
              Allow this site
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void update(() => excludePlaybackSite(source))}
            >
              Exclude this site
            </button>
          ))}
        <button type="button" onClick={openSettings}>
          Settings
        </button>
      </div>
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
