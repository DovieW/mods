import { useEffect, useState } from "react";
import { OptionalSetting } from "../../../ui/optional-setting";
import {
  changeNativeThemeRule,
  readNativeThemeRules,
  watchNativeThemeRules,
} from "../adapters/options";
import { assistDarkMenu, nativeDarkMenu } from "../adapters/worker";

export function NativeDarkSettings() {
  const [rules, setRules] = useState<
    Awaited<ReturnType<typeof readNativeThemeRules>>
  >([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let mounted = true;
    function refresh() {
      void readNativeThemeRules().then(
        (value) => {
          if (mounted) setRules(value);
        },
        () => {
          if (mounted) setError("Couldn’t load saved site themes.");
        },
      );
    }
    refresh();
    const stop = watchNativeThemeRules(refresh);
    return () => {
      mounted = false;
      stop();
    };
  }, []);
  function change(origin: string, action: "enable" | "disable" | "remove") {
    setBusy(true);
    setError("");
    void changeNativeThemeRule(origin, action)
      .catch((reason: unknown) => {
        setError(
          reason instanceof Error
            ? reason.message
            : "Couldn’t update this site.",
        );
      })
      .finally(() => {
        setBusy(false);
      });
  }
  return (
    <>
      <h3 id="native-dark-mode" tabIndex={-1}>
        Site dark themes
      </h3>
      <OptionalSetting
        id="native-dark-menu"
        label="Show Use this site’s dark theme in the right-click menu"
        description="Use a clear theme control on the current page. After the page turns dark, you can enable the saved rule for future visits."
        read={nativeDarkMenu.enabled}
        write={nativeDarkMenu.set}
      />
      <OptionalSetting
        id="native-dark-assistance"
        label="Show Find dark mode with AI in the right-click menu"
        description="When you choose this action, the desktop helper can send a short list of appearance control labels to OpenAI. Verified rules apply locally on future visits."
        read={assistDarkMenu.enabled}
        write={assistDarkMenu.set}
      />
      {rules.length > 0 && (
        <ul aria-label="Saved site dark themes" className="custom-list">
          {rules.map(({ origin, enabled, granted }) => (
            <li className="custom-row" key={origin}>
              <span>
                <strong>{origin}</strong>
                <small className="rule-meta">
                  {enabled && granted
                    ? "Applies on future visits"
                    : enabled
                      ? "Site access needed"
                      : "Learned on this site"}
                </small>
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  change(origin, enabled && granted ? "disable" : "enable");
                }}
              >
                {enabled && granted ? "Disable" : "Use automatically"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  change(origin, "remove");
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
