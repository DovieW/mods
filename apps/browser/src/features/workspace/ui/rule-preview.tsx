import { RuleManager } from "./rule-manager";
import { useState, type SubmitEvent } from "react";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import { testUrl, type RulePreviewInput } from "../adapters/rule-preview";
import { optionsHash } from "./model";

const gestures = [
  ["address", "Navigate to the URL"],
  ["link", "Click a link"],
  ["new-tab", "Click a link that opens a new tab"],
  ["modified", "Use a modifier or middle click"],
] as const satisfies readonly (readonly [
  RulePreviewInput["gesture"],
  string,
])[];

export function RulePreview({
  control,
  site,
}: {
  control: string;
  site: string;
}) {
  const [gesture, setGesture] =
    useState<RulePreviewInput["gesture"]>("address");
  const [result, setResult] = useState<Awaited<ReturnType<typeof testUrl>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    function field(name: string) {
      const value = fields.get(name);
      return typeof value === "string" ? value : "";
    }
    setResult(undefined);
    setError("");
    setBusy(true);
    try {
      setResult(
        await testUrl({
          address: field("address"),
          source: field("source"),
          script: field("script"),
          gesture,
        }),
      );
    } catch (reason: unknown) {
      setError(
        reason instanceof Error ? reason.message : "Could not test this URL.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="workflow-settings rule-test">
      <nav className="settings-actions" aria-label="Rule editors">
        <a href={optionsHash("Link opening rules")}>Link opening rules</a>
        <a href={optionsHash("URL rules")}>URL rules</a>
        <a href={optionsHash("Pin rules")}>Pin rules</a>
        <a href={optionsHash("Page rules")}>Page rules</a>
      </nav>
      <RuleManager key={control + site} control={control} site={site} />
      <h3>Test a URL</h3>
      <p className="muted">
        Preview what your saved Browser Mods rules do with a link or an HTTP
        navigation.
      </p>
      <form onSubmit={(event) => void submit(event)} aria-label="Test a URL">
        <fieldset disabled={busy}>
          <legend>Navigation</legend>
          <label className="field">
            Destination URL
            <Input
              id="test-url"
              name="address"
              type="url"
              required
              maxLength={16_000}
            />
          </label>
          <label className="field">
            How you open it
            <Select
              aria-label="How you open it"
              value={gesture}
              options={gestures}
              disabled={busy}
              onValueChange={(value) => {
                const choice = gestures.find(([id]) => id === value);
                if (choice) setGesture(choice[0]);
              }}
            />
          </label>
          {gesture !== "address" && (
            <label className="field">
              Source page URL
              <Input name="source" type="url" required maxLength={16_000} />
            </label>
          )}
          <label className="field">
            Script URL on the destination page (optional)
            <Input name="script" type="url" maxLength={16_000} />
          </label>
          <button type="submit" disabled={busy}>
            {busy ? "Testing…" : "Test URL"}
          </button>
        </fieldset>
      </form>
      {error && <p role="alert">{error}</p>}
      {result && (
        <section
          aria-label="URL test result"
          aria-live="polite"
          className="rule-test-result"
        >
          {result.link && (
            <>
              <h3>Link opening</h3>
              <p>{result.link.behavior}</p>
              {result.link.detail && (
                <p className="muted">{result.link.detail}</p>
              )}
            </>
          )}
          <h3>Destination</h3>
          {result.steps.length > 0 && (
            <ol>
              {result.steps.map(({ label, href }, index) => (
                <li key={`${href}-${index}`}>
                  <strong>{label}</strong>
                  <div>{href}</div>
                </li>
              ))}
            </ol>
          )}
          {result.steps.length === 0 && <p>{result.address}</p>}
          {result.blocked && <p>Blocked by {result.blocked}.</p>}
          {"pinned" in result && result.pinned && (
            <p>Matching pin rules would pin this tab.</p>
          )}
          {result.limited && (
            <p>The URL rules enter a loop or exceed the redirect limit.</p>
          )}
          {!result.blocked && !result.limited && (
            <>
              <h3>Page effects</h3>
              {result.effects.length ? (
                <ul className="custom-list">
                  {result.effects.map(
                    ({ name, action, detail, reload }, index) => (
                      <li key={`${name}-${index}`}>
                        <strong>{action}</strong> · {name}
                        {detail && <div>{detail}</div>}
                        <div className="muted">{reload}</div>
                      </li>
                    ),
                  )}
                </ul>
              ) : (
                <p className="muted">No matching active page rules.</p>
              )}
            </>
          )}
          {result.missing.size > 0 && (
            <>
              <h3>Site access needed</h3>
              <ul>
                {[...result.missing].map((label) => (
                  <li key={label}>{label}</li>
                ))}
              </ul>
              <a href={optionsHash("Site access")}>Review site access</a>
            </>
          )}
        </section>
      )}
    </section>
  );
}
