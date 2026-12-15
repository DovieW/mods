type Attachment = { name: string; type: string; base64: string };
export type Prompt = { text: string; images: Attachment[] };
export type SendResult = "sent" | "uncertain" | "unavailable" | "upload_failed";

// Chrome serializes this function and runs it in the top frame of the new chat.
export async function sendInComposer(prompt: Prompt): Promise<SendResult> {
  const fresh = () =>
    location.origin === "https://chatgpt.com" && location.pathname === "/";
  if (!fresh()) return "unavailable";

  function wait<T>(
    read: (check: () => void) => T | undefined,
    milliseconds: number,
  ) {
    return new Promise<T | undefined>((resolve) => {
      let done = false;
      const observer = new MutationObserver(check);
      const timer = setTimeout(() => {
        finish(undefined);
      }, milliseconds);
      function finish(value: T | undefined) {
        done = true;
        observer.disconnect();
        document.removeEventListener("load", check, true);
        clearTimeout(timer);
        resolve(value);
      }
      function check() {
        if (done) return;
        if (!fresh()) {
          finish(undefined);
          return;
        }
        const value = read(check);
        if (value !== undefined) finish(value);
      }
      observer.observe(document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      document.addEventListener("load", check, true);
      check();
    });
  }

  const selector =
    "#prompt-textarea[contenteditable=true], [data-composer-input] [contenteditable=true]";
  const attachmentSelector = "[data-composer-attachments]";
  const editor = await wait(() => {
    const matches = document.querySelectorAll<HTMLElement>(selector);
    return matches.length === 1 ? matches[0] : undefined;
  }, 10000);
  const form = editor?.closest("form");
  const modal = '[aria-modal="true"][role="dialog"], dialog[open]';
  const userTurn = '[data-message-author-role="user"]';
  const text = () => editor?.innerText.trim() ?? "";
  const hasAttachments = () =>
    !!form?.querySelector(attachmentSelector)?.children.length;
  if (
    !editor ||
    !form ||
    text() ||
    hasAttachments() ||
    document.querySelector(`${modal}, ${userTurn}`)
  )
    return "unavailable";

  if (prompt.text) {
    editor.focus();
    // Use Chrome’s native editing transaction so the rich editor receives input.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    document.execCommand("insertText", false, prompt.text);
    if (text() !== prompt.text.trim()) return "unavailable";
  }
  const transfer = new DataTransfer();
  const previews = new Map<string, number[]>();
  const files = prompt.images.map(({ name, type, base64 }) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const file = new File([bytes], `new-tab-${crypto.randomUUID()}-${name}`, {
      type,
    });
    transfer.items.add(file);
    return { file, bytes };
  });
  if (files.length) {
    editor.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
  }

  const button = await wait(
    (check) => {
      if (
        !editor.isConnected ||
        editor.closest("form") !== form ||
        document.querySelector(`${modal}, ${userTurn}`)
      )
        return;
      if (text() !== prompt.text.trim()) return;
      const tray = form.querySelector(attachmentSelector);
      if (tray?.querySelector('[data-state="error"]')) return "upload_failed";
      const send = form.querySelector<HTMLButtonElement>(
        'button[data-testid="send-button"], button#composer-submit-button[aria-label="Send prompt"]',
      );
      if (
        !send ||
        send.disabled ||
        send.getAttribute("aria-disabled") === "true"
      )
        return;
      if (!files.length) return hasAttachments() ? undefined : send;
      if (
        !tray ||
        tray.querySelector(
          '[aria-busy="true"], [role="progressbar"], [data-state="uploading"], [data-state="error"]',
        )
      )
        return;
      const labels = [
        ...tray.querySelectorAll(
          "[alt], [title], [aria-label], [data-filename], span",
        ),
      ].flatMap((element) => [
        element.getAttribute("alt"),
        element.getAttribute("title"),
        element.getAttribute("aria-label"),
        element.getAttribute("data-filename"),
        element.matches("span") ? element.textContent : null,
      ]);
      const matched = new Set<number>();
      files.forEach(({ file }, index) => {
        if (labels.some((label) => label?.includes(file.name)))
          matched.add(index);
      });
      for (const image of tray.querySelectorAll("img")) {
        if (matched.size === files.length) break;
        const src = image.src;
        if (
          !image.complete ||
          !image.naturalWidth ||
          !src.startsWith(`blob:${location.origin}/`)
        )
          continue;
        const candidates = previews.get(src);
        if (candidates) {
          const index = candidates.find((candidate) => !matched.has(candidate));
          if (index !== undefined) matched.add(index);
          continue;
        }
        previews.set(src, []);
        void fetch(src)
          .then(async (response) => {
            const bytes = new Uint8Array(await response.arrayBuffer());
            previews.set(
              src,
              files.flatMap((item, index) =>
                item.bytes.length === bytes.length &&
                item.bytes.every((byte, offset) => byte === bytes[offset])
                  ? [index]
                  : [],
              ),
            );
            check();
          })
          .catch(() => undefined);
      }
      if (matched.size === files.length) return send;
    },
    files.length ? 30000 : 5000,
  );
  if (button === "upload_failed") return button;
  if (!button || !fresh())
    return files.length ? "upload_failed" : "unavailable";
  button.click();

  // Observing the conversation turn is stronger than an emptied input alone.
  return (await new Promise<boolean>((resolve) => {
    const observer = new MutationObserver(check);
    const timer = setTimeout(() => {
      finish(false);
    }, 12000);
    function finish(sent: boolean) {
      observer.disconnect();
      clearTimeout(timer);
      resolve(sent);
    }
    function check() {
      const messages = [...document.querySelectorAll(userTurn)];
      if (messages.length !== 1) return;
      const message = messages[0];
      if (
        message &&
        (!prompt.text ||
          message.textContent.trim().includes(prompt.text.trim())) &&
        (!files.length ||
          message.querySelectorAll("img").length >= files.length ||
          files.every(({ file }) => message.textContent.includes(file.name)))
      )
        finish(true);
    }
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
    });
    check();
  }))
    ? "sent"
    : "uncertain";
}
