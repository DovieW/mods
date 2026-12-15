import { useState, useEffect } from "react";
import { read, save } from "../adapters/storage";
export function HomeDictation() {
  const [enabled, toggle] = useState(false);
  const [rules, edit] = useState("");
  const [message, notify] = useState("");
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void read()
      .then((s) => {
        toggle(s.enabled);
        edit(s.rules);
        setReady(true);
      })
      .catch(() => {
        notify("Could not read site rules.");
      });
  }, []);
  return (
    <section
      id="home-dictation"
      tabIndex={-1}
      className="workflow-settings desktop-connection"
    >
      <h3>Home dictation</h3>
      <p>
        Let Desktop Mods check the focused editor and its site rule. Grant page
        and native helper access, then reload existing tabs. Private windows and
        password fields are excluded.
      </p>
      <label>
        <input
          type="checkbox"
          checked={enabled}
          disabled={!ready}
          onChange={(event) => {
            toggle(event.currentTarget.checked);
          }}
        />{" "}
        Allow dictation in this browser
      </label>
      <p>
        Inherit the app rule or enter one hostname and action per line. Use
        enter, paste or block. Blocking includes subdomains.
      </p>
      <label>
        Site rules
        <br />
        <textarea
          rows={4}
          cols={34}
          value={rules}
          placeholder="example.org paste"
          disabled={!ready}
          onChange={(event) => {
            edit(event.currentTarget.value);
          }}
        />
      </label>
      <div>
        <button
          type="button"
          disabled={!ready}
          onClick={() => {
            void save(enabled, rules)
              .then((ok) => {
                notify(
                  ok
                    ? "Site rules saved."
                    : "Allow both permissions to enable dictation.",
                );
              })
              .catch(() => {
                notify(
                  "Check for duplicate hosts and use enter, paste or block.",
                );
              });
          }}
        >
          Save site rules
        </button>
      </div>
      <p role="status">{message}</p>
    </section>
  );
}
