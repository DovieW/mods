import { useEffect, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import {
  configureWebsiteTime,
  readWebsiteTimeSettings,
  watchWebsiteTimeSettings,
} from "../adapters/settings";

export function WebsiteTimeSettings() {
  const [settings, setSettings] =
    useState<Awaited<ReturnType<typeof readWebsiteTimeSettings>>>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: true }>();
  useEffect(() => {
    let live = true;
    const refresh = () => {
      void readWebsiteTimeSettings().then(
        (result) => {
          if (live) setSettings(result);
        },
        () => {
          if (live)
            setFeedback({
              text: "Could not load website time settings.",
              error: true,
            });
        },
      );
    };
    const unwatch = watchWebsiteTimeSettings(refresh);
    refresh();
    return () => {
      live = false;
      unwatch();
    };
  }, []);

  async function change(action: Parameters<typeof configureWebsiteTime>[0]) {
    setBusy(true);
    setFeedback(undefined);
    try {
      await configureWebsiteTime(action);
      setSettings(await readWebsiteTimeSettings());
      if (action === "test")
        setFeedback({ text: "Connected to local ActivityWatch." });
    } catch (cause) {
      setFeedback({
        text:
          cause instanceof Error
            ? cause.message
            : "Could not update website time.",
        error: true,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="website-time" aria-label="Website time" tabIndex={-1}>
      <p>
        Send hostnames and time spent on the active website to local
        ActivityWatch while Chrome is in front and you are active. Recording
        pauses after a minute without input and excludes incognito windows.
      </p>
      {settings?.available === false ? (
        <p>
          Website time is available on Kubuntu with the Browser Mods desktop
          helper.
        </p>
      ) : (
        <>
          <p>
            Keep the ActivityWatch desktop window watcher running. Test the
            connection, then turn off ActivityWatch Web Watcher in this Chrome
            profile before recording.
          </p>
          <label className="check">
            <Checkbox
              disabled={!settings || busy}
              checked={settings?.enabled === true}
              onCheckedChange={(checked) =>
                void change(checked === true ? "enable" : "disable")
              }
            />
            Record website time in this Chrome profile
          </label>
          <div className="settings-actions">
            <button
              type="button"
              disabled={!settings || busy}
              onClick={() => void change("test")}
            >
              Test connection
            </button>
            <a href="http://127.0.0.1:5600/" target="_blank" rel="noreferrer">
              Open ActivityWatch
            </a>
          </div>
          {settings?.enabled && !settings.allowed && (
            <>
              <p role="status">Recording paused until access is restored.</p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void change("enable")}
              >
                Restore access
              </button>
            </>
          )}
          {settings?.issue && <p role="alert">{settings.issue}</p>}
        </>
      )}
      {feedback && (
        <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>
      )}
    </section>
  );
}
