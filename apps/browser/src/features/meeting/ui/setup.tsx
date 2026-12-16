import { timestamp } from "../../../contracts/meeting";
import { useState, useEffect } from "react";
import type { MeetingState } from "../../../contracts/meeting";
import {
  defaults,
  grantMic,
  remember,
  microphoneOptions,
  startMeeting,
  meetingAction,
  visual,
  type Choice,
} from "../adapters/page";
import { MeetingPreferencesPanel } from "./preferences";

export type Run = (action: () => Promise<unknown>, success?: string) => void;
type Config = Awaited<ReturnType<typeof defaults>>;
function Mic({
  config,
  value,
  set,
  run,
}: {
  config: Config;
  value: string;
  set: (v: string) => void;
  run: Run;
}) {
  const [devices, update] = useState<MediaDeviceInfo[]>([]);
  const [saved, save] = useState(config.mic);
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void microphoneOptions()
        .then((list) => {
          if (active) update(list);
        })
        .catch(() => {});
    };
    refresh();
    navigator.mediaDevices.addEventListener("devicechange", refresh);
    return () => {
      active = false;
      navigator.mediaDevices.removeEventListener("devicechange", refresh);
    };
  }, []);
  return (
    <div className="column">
      <label>
        Microphone
        <select
          value={value}
          onChange={(e) => {
            set(e.currentTarget.value);
          }}
        >
          <option value="">Off</option>
          <option value="default">System default</option>
          {value &&
            value !== "default" &&
            !devices.some((d) => d.deviceId === value) && (
              <option value={value}>Saved microphone · check connection</option>
            )}
          {devices.map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || "Microphone " + String(i + 1)}
            </option>
          ))}
        </select>
      </label>
      <div className="row">
        {!devices.length && (
          <button
            onClick={() => {
              run(async () => {
                await grantMic("default");
                update(await microphoneOptions());
              });
            }}
          >
            Show microphones
          </button>
        )}
        {value !== saved ? (
          <button
            className="quiet"
            onClick={() => {
              run(async () => {
                await remember(config.micKey, value);
                save(value);
              }, "Default microphone saved.");
            }}
          >
            Make default for Meetings
          </button>
        ) : (
          <small>Default for Meetings</small>
        )}
      </div>
    </div>
  );
}
export function Setup({
  config,
  panel,
  run,
  busy,
  started,
}: {
  config: Config;
  panel: boolean;
  run: Run;
  busy: boolean;
  started: () => void;
}) {
  const [choice, setChoice] = useState<Choice>(panel ? "current" : "tab");
  const [mic, setMic] = useState(config.mic);
  const [engine, setEngine] = useState(config.engine);
  const [dirty, setDirty] = useState(false);
  const loop = choice === "loopback";
  return (
    <section className="card column">
      <h2>Start a meeting</h2>
      <label>
        Audio source
        <select
          value={choice}
          onChange={(e) => {
            setChoice(e.currentTarget.value as Choice);
          }}
        >
          {panel && <option value="current">Current tab</option>}
          <option value="tab">Choose tab</option>
          <option value="window">Window</option>
          <option value="desktop">Entire desktop</option>
          <option value="microphone">Microphone only</option>
          <option value="loopback">Desktop output · Desktop Mods</option>
        </select>
      </label>
      {!loop && <Mic config={config} value={mic} set={setMic} run={run} />}
      {!loop && (
        <label>
          Transcribe with
          <select
            value={engine}
            onChange={(e) => {
              setEngine(
                e.currentTarget.value === "native" ? "native" : "browser",
              );
            }}
          >
            <option value="browser">Browser · {config.provider}</option>
            <option value="native">Desktop Mods · OpenAI</option>
          </select>
        </label>
      )}
      <button
        className="primary wide"
        disabled={busy || dirty || (choice === "microphone" && !mic)}
        onClick={() => {
          run(async () => {
            await startMeeting(choice, mic, loop ? "native" : engine, config);
            started();
          });
        }}
      >
        Start meeting
      </button>
      <small>
        {loop
          ? "Captures all playback through Desktop Mods. Choose Entire desktop to include your microphone."
          : choice === "window" || choice === "desktop"
            ? "Select Share audio if your system offers it. "
            : ""}{" "}
        Audio goes to{" "}
        {loop || engine === "native"
          ? "OpenAI via Desktop Mods"
          : config.provider}{" "}
        for transcription. Only text and the visuals you save stay here.
      </small>
      <details>
        <summary>Transcription settings</summary>
        <MeetingPreferencesPanel onDirty={setDirty} />
      </details>
    </section>
  );
}
export function CaptureControls({
  state,
  config,
  busy,
  run,
  panel,
}: {
  state: MeetingState;
  panel: boolean;
  config: Config;
  busy: boolean;
  run: Run;
}) {
  const [now, setNow] = useState(Date.now);
  const [level, setLevel] = useState({ mic: 0, output: 0 });
  const [source, setSource] = useState<"current" | "tab" | "window" | "screen">(
    panel ? "current" : "tab",
  );
  useEffect(() => {
    const bus = new BroadcastChannel("mods.meeting.levels");
    bus.onmessage = ({
      data,
    }: MessageEvent<{ id: string; mic: number; output: number }>) => {
      if (data.id === state.id) setLevel(data);
    };
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
      bus.close();
    };
  }, [state.id]);
  const { phase, id, mic = "", muted, clip } = state;
  const live = phase === "recording",
    paused = phase === "paused";
  const loop = state.loopback;
  function changeMic(value: string, mute: boolean) {
    run(async () => {
      if (value !== mic) await grantMic(value);
      await meetingAction("mic", { id, mic: value, muted: mute });
    });
  }
  return (
    <div className="column controls">
      <div className="row status">
        <strong className="live grow">
          {live
            ? "● Live"
            : paused
              ? "Paused"
              : phase === "starting"
                ? "Starting…"
                : "Finishing…"}{" "}
          · {timestamp(now - state.started)}
        </strong>
        {mic && (
          <button
            aria-pressed={!!muted}
            onClick={() => {
              changeMic(mic, !muted);
            }}
          >
            {muted ? "Unmute mic" : "Mute mic"}
          </button>
        )}
        {(live || paused) && !loop && (
          <button
            disabled={busy}
            onClick={() => {
              run(() => meetingAction("pause", { id }));
            }}
          >
            {paused ? "Resume" : "Pause"}
          </button>
        )}
        <button
          className="danger"
          aria-label="Stop recording"
          disabled={phase === "finishing"}
          onClick={() => {
            run(() => meetingAction("stop", { id }));
          }}
        >
          Stop<span> recording</span>
        </button>
      </div>
      {(live || paused) && (
        <details>
          <summary>
            Audio controls{" "}
            {mic && (
              <>
                {" "}
                · Mic <meter aria-label="Microphone level" value={level.mic} />
              </>
            )}
            {state.source !== "microphone" && !loop && (
              <>
                {" "}
                · Call{" "}
                <meter aria-label="Playback level" value={level.output} />
              </>
            )}
          </summary>
          {!loop && (
            <Mic
              value={mic}
              set={(v) => {
                changeMic(v, false);
              }}
              run={run}
              config={config}
            />
          )}
          {state.mode === "chunks" && (
            <button
              onClick={() => {
                run(() => meetingAction("flush", { id }));
              }}
            >
              Send chunk now
            </button>
          )}
        </details>
      )}
      {live && (
        <div className="row">
          <select
            className="grow"
            aria-label="Visual source"
            value={source}
            onChange={(e) => {
              setSource(e.currentTarget.value as typeof source);
            }}
          >
            {panel && <option value="current">Active tab</option>}
            <option value="tab">Choose tab</option>
            <option value="window">Window</option>
            <option value="screen">Screen</option>
          </select>
          <button
            disabled={busy}
            onClick={() => {
              run(() => visual(id, source, "image"), "Screenshot saved.");
            }}
          >
            Screenshot
          </button>
          <button
            disabled={busy}
            className={clip ? "danger" : ""}
            onClick={() => {
              run(() => visual(id, source, clip ? "end" : "clip"));
            }}
          >
            {clip ? "● Stop clip " + timestamp(now - clip) : "Record clip"}
          </button>
        </div>
      )}
    </div>
  );
}
