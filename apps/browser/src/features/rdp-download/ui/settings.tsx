import { useEffect, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { Input } from "../../../ui/input";
import {
  configurePortal,
  enableRdp,
  loadRdpPreferences,
  readRdpRun,
  setAutoSubmitF5,
  setNativeAutofill,
  setPolicyAcceptance,
  setRdpDownloadOption,
  setPreferSecurityKey,
} from "../adapters/storage";
import { hasDesktopAccess, requestDesktopAccess } from "../adapters/native";
import {
  isMicrosoftSignIn,
  makePortal,
  portalAddress,
  type Preferences,
  type Run,
} from "../domain/portal";

const downloadOptions = {
  autoDownload: ["rdp-auto-download", "Automatically download the RDP file"],
  downloadAfterFlow: [
    "rdp-after-flow",
    "Only download after reaching the desktop page through the F5 flow",
  ],
  pauseDownloadWhenInactive: [
    "rdp-pause-inactive",
    "Wait until the portal tab is active before downloading",
  ],
} as const;

const microsoftStatusText = {
  "looking-for-form": "Waiting for a recognized Microsoft sign-in form.",
  "waiting-for-focus": "Return to the Microsoft sign-in tab to continue.",
  "sending-shortcut": "Sending Alt+B to Bitwarden.",
  "helper-failed":
    "Automatic autofill was unavailable. Press Alt+B to fill with Bitwarden.",
  "waiting-for-fill": "Shortcut sent. Waiting for Bitwarden to fill the form.",
  "no-fill": "Browser Mods did not see Bitwarden fill the Microsoft form.",
  submitting:
    "Submitting the filled Microsoft form. Complete verification when prompted.",
} satisfies Record<NonNullable<Run["microsoftStatus"]>, string>;

export function RdpSettings({
  url,
  tabId,
}: {
  url: string;
  tabId: number | undefined;
}) {
  const [prefs, setPrefs] = useState<Preferences>();
  const [run, setRun] = useState<Run>();
  const [portalUrl, setPortalUrl] = useState("");
  const [label, setLabel] = useState("");
  const [account, setAccount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [portalSaved, setPortalSaved] = useState(false);
  const [desktopAccess, setDesktopAccess] = useState<boolean>();
  useEffect(() => {
    let active = true;
    void hasDesktopAccess()
      .then((allowed) => {
        if (active) setDesktopAccess(allowed);
      })
      .catch(() => {});
    void loadRdpPreferences()
      .then((value) => {
        if (active) {
          setPrefs(value);
          setPortalUrl(
            value.portal
              ? value.portal.origin
              : (makePortal(url, "placeholder")?.origin ?? ""),
          );
          setLabel(value.portal?.desktop ?? "");
          setAccount(value.portal?.account ?? "");
        }
      })
      .catch(() => {
        if (active) setError("Could not read RDP settings.");
      });
    if (tabId !== undefined)
      void readRdpRun(tabId)
        .then((value) => {
          if (active) setRun(value);
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [tabId, url]);

  async function save(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
      setPrefs(await loadRdpPreferences());
      setDesktopAccess(await hasDesktopAccess());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the helper.");
    } finally {
      setBusy(false);
    }
  }

  const portalInput = portalAddress(portalUrl.trim());
  const portal = portalInput
    ? makePortal(
        portalInput.pathname === "/"
          ? portalInput.origin + "/vdesk/webtop.eui"
          : portalInput.href,
        label,
        account,
      )
    : null;
  const address = portalAddress(url);
  const policyOrigin =
    address?.pathname === "/my.policy"
      ? address.origin
      : (prefs?.portal?.origin ?? prefs?.policyOrigin);
  const microsoft =
    run?.phase === "waiting" && address && isMicrosoftSignIn(address);
  return (
    <section aria-label="RDP settings">
      <label className="check">
        <Checkbox
          checked={prefs?.enabled ?? true}
          disabled={!prefs || busy}
          onCheckedChange={(checked) => {
            void save(() => enableRdp(checked === true));
          }}
        />
        Enable RDP download helper
      </label>
      {prefs?.enabled &&
        (Object.keys(downloadOptions) as (keyof typeof downloadOptions)[]).map(
          (key) => {
            const [id, label] = downloadOptions[key];
            return (
              <label className="check" key={key} id={id}>
                <Checkbox
                  checked={prefs[key] !== false}
                  disabled={
                    busy ||
                    (key !== "autoDownload" && prefs.autoDownload === false)
                  }
                  onCheckedChange={(checked) => {
                    void save(() =>
                      setRdpDownloadOption(key, checked === true),
                    );
                  }}
                />
                {label}
              </label>
            );
          },
        )}
      {prefs?.enabled && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!portal) {
              setError(
                "Enter the HTTPS address of your F5 portal and the desktop tile name.",
              );
              return;
            }
            void save(async () => {
              await configurePortal(portal);
              setPortalUrl(portal.origin);
              setLabel(portal.desktop);
              setAccount(portal.account ?? "");
              setPortalSaved(true);
            });
          }}
          onInput={() => {
            setPortalSaved(false);
            setError("");
          }}
        >
          <label className="field">
            F5 portal URL
            <Input
              type="url"
              value={portalUrl}
              placeholder="https://remote.example.com"
              required
              disabled={busy}
              onChange={(event) => {
                setPortalUrl(event.target.value);
              }}
            />
          </label>
          <div className="field">
            <label htmlFor="rdp-desktop-tile">F5 desktop tile name</label>
            <Input
              id="rdp-desktop-tile"
              aria-describedby="rdp-desktop-tile-help"
              type="text"
              value={label}
              maxLength={160}
              required
              disabled={busy}
              onChange={(event) => {
                setLabel(event.target.value);
              }}
            />
            <span id="rdp-desktop-tile-help" className="muted">
              Enter the exact name of the desktop tile you click after signing
              in to F5.
            </span>
          </div>
          <label className="field">
            Microsoft work email (optional)
            <Input
              type="email"
              value={account}
              maxLength={254}
              disabled={busy}
              onChange={(event) => {
                setAccount(event.target.value);
              }}
            />
          </label>
          <button disabled={busy}>Save this portal</button>
          {portalSaved && <p role="status">Portal saved.</p>}
        </form>
      )}
      {prefs?.enabled && policyOrigin && (
        <label className="check">
          <Checkbox
            checked={prefs.policyOrigin === policyOrigin}
            disabled={busy}
            onCheckedChange={(checked) => {
              void save(() =>
                setPolicyAcceptance(policyOrigin, checked === true),
              );
            }}
          />
          Automatically accept the F5 monitoring notice
        </label>
      )}
      {prefs?.enabled &&
        prefs.policyOrigin &&
        prefs.policyOrigin === prefs.portal?.origin && (
          <label className="check">
            <Checkbox
              checked={prefs.autoSubmitF5 === true}
              disabled={busy}
              onCheckedChange={(checked) => {
                void save(() => setAutoSubmitF5(checked === true));
              }}
            />
            Submit the filled F5 login form
          </label>
        )}
      {prefs?.enabled && microsoft && (
        <p role="status">
          {prefs.nativeAutofill && run.microsoftStatus
            ? microsoftStatusText[run.microsoftStatus]
            : "Press Alt+B to fill the Microsoft form with Bitwarden. Complete verification to continue."}
        </p>
      )}
      {prefs?.enabled && prefs.portal?.account && (
        <>
          <label className="check">
            <Checkbox
              checked={prefs.nativeAutofill === true}
              disabled={busy}
              onCheckedChange={(checked) => {
                void save(() => setNativeAutofill(checked === true));
              }}
            />
            Use the desktop helper for Bitwarden autofill
          </label>
          <label className="check">
            <Checkbox
              checked={prefs.preferSecurityKey === true}
              disabled={busy}
              onCheckedChange={(checked) => {
                void save(() => setPreferSecurityKey(checked === true));
              }}
            />
            Prefer a security key for Microsoft sign-in
          </label>
        </>
      )}
      {prefs?.enabled && prefs.portal && desktopAccess === false && (
        <button disabled={busy} onClick={() => void save(requestDesktopAccess)}>
          Allow desktop session checks
        </button>
      )}
      {prefs?.enabled && run?.phase === "downloaded" && (
        <p role="status">RDP file downloaded.</p>
      )}
      {prefs?.enabled && run?.phase === "connected" && (
        <p role="status">Remote Desktop is already connected.</p>
      )}
      {prefs?.enabled && run?.phase === "requested" && (
        <p role="status">
          {Date.now() - (run.started ?? 0) > 60_000
            ? "RDP download could not be confirmed."
            : "Checking the RDP download…"}
        </p>
      )}
      {prefs?.enabled && run?.phase === "stopped" && (
        <p role="status">
          RDP helper stopped. Check the portal or start a fresh visit.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
