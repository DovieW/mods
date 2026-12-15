import { useEffect, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { Input } from "../../../ui/input";
import {
  chatgptActivityLimits,
  chatgptActivitySeconds,
  type ChatgptScreenshotSettings,
} from "../../../contracts/chatgpt-screenshot";
import {
  allowBrowserKeyboard,
  browserKeyboardAccess,
  canAttach,
  terminalSelected,
  selectTerminal,
  desktopSelected,
  selectDesktop,
  setChatgptAccess,
} from "../adapters/access";

export function ChatgptScreenshotOptions({
  settings,
  save,
  fail,
}: {
  settings: ChatgptScreenshotSettings;
  save: <K extends keyof ChatgptScreenshotSettings>(
    key: K,
    value: ChatgptScreenshotSettings[K],
  ) => Promise<void>;
  fail: (reason: unknown) => void;
}) {
  const [allowed, setAllowed] = useState<boolean>();
  const [desktop, setDesktop] = useState(false);
  const [terminal, setTerminal] = useState(false);
  const [keyboardAllowed, setKeyboardAllowed] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [seconds, setSeconds] = useState(
    String(settings.chatgptActivitySeconds),
  );

  useEffect(() => {
    let alive = true;
    void Promise.all([
      canAttach(),
      desktopSelected(),
      browserKeyboardAccess(),
      terminalSelected(),
    ])
      .then(([allowed, desktop, keyboardAllowed, terminal]) => {
        if (alive) {
          setAllowed(allowed);
          setDesktop(desktop);
          setKeyboardAllowed(keyboardAllowed);
          setTerminal(terminal);
        }
      })
      .catch(fail);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    setSeconds(String(settings.chatgptActivitySeconds));
  }, [settings.chatgptActivitySeconds]);

  async function updateAccess(enabled: boolean) {
    setBusy(true);
    try {
      await setChatgptAccess(enabled);
      setAllowed(enabled);
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  }

  async function updateDestination(enabled: boolean) {
    setBusy(true);
    try {
      await selectDesktop(enabled);
      setDesktop(enabled);
      if (enabled) setKeyboardAllowed(true);
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  }

  async function enableKeyboard() {
    setBusy(true);
    try {
      await allowBrowserKeyboard();
      setKeyboardAllowed(true);
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  }

  async function updateTerminal(enabled: boolean) {
    setBusy(true);
    try {
      await selectTerminal(enabled);
      setTerminal(enabled);
      if (enabled) setKeyboardAllowed(true);
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  }

  function saveActivityWindow() {
    const value = Number(seconds);
    if (chatgptActivitySeconds(value)) {
      if (value !== settings.chatgptActivitySeconds)
        void save("chatgptActivitySeconds", value);
      setSeconds(String(value));
    } else setSeconds(String(settings.chatgptActivitySeconds));
  }

  return (
    <section
      id="chatgpt-screenshot"
      aria-label="ChatGPT attachment"
      tabIndex={-1}
    >
      <h3>Attach screenshot to ChatGPT</h3>
      <p>
        Use this command from the toolbar or assign a keyboard shortcut. Use the
        ChatGPT conversation before returning to the tab you want to capture.
        The screenshot is attached to the draft, which can upload the image to
        ChatGPT before you send it.
      </p>
      <label className="check">
        <Checkbox
          checked={desktop}
          disabled={busy || allowed === undefined}
          onCheckedChange={(checked) =>
            void updateDestination(checked === true)
          }
        />
        Paste into the ChatGPT desktop app on Kubuntu
      </label>
      {desktop && (
        <p className="muted">
          The shortcut picks the most recently used enabled destination. Leave
          the desktop composer ready before returning to Chrome. Desktop paste
          uses the clipboard.
        </p>
      )}
      {keyboardAllowed !== undefined && (
        <label className="check">
          <Checkbox
            checked={terminal}
            disabled={busy}
            onCheckedChange={(checked) => void updateTerminal(checked === true)}
          />
          Paste into recent terminal windows on Kubuntu
        </label>
      )}
      {terminal && (
        <p className="muted">
          The shortcut brings the terminal forward and sends Ctrl+V to whatever
          is selected there.
        </p>
      )}
      {allowed !== undefined && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void updateAccess(!allowed)}
        >
          {allowed
            ? "Turn off ChatGPT tab attachment"
            : "Enable ChatGPT tab attachment"}
        </button>
      )}
      {(allowed || !desktop) && (
        <label className="check">
          <Checkbox
            checked={settings.chatgptCopyClipboard}
            onCheckedChange={(checked) => {
              void save("chatgptCopyClipboard", checked === true);
            }}
          />
          Also copy to clipboard
        </label>
      )}
      {allowed &&
        settings.chatgptCopyClipboard &&
        keyboardAllowed === false && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void enableKeyboard()}
          >
            Allow keyboard paste in Chrome
          </button>
        )}
      <p className="muted">
        If attachment cannot be confirmed, the shortcut copies the screenshot to
        the clipboard.
      </p>
      <label className="field">
        Recent ChatGPT activity window (seconds, also used for terminal paste)
        <Input
          type="number"
          min={chatgptActivityLimits.min}
          max={chatgptActivityLimits.max}
          inputMode="numeric"
          value={seconds}
          onChange={(event) => {
            setSeconds(event.currentTarget.value);
          }}
          onBlur={saveActivityWindow}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
      </label>
    </section>
  );
}
