import { EMPTY_NEW_TAB_HASH } from "../../../contracts/browser";
import { mountBackground } from "./background-settings";
import { handoff, openChat, requestChatAccess } from "../adapters/chatgpt";
import { quoteDisplay } from "./quote-display";
import { readChoice } from "../adapters/pages";
import { nextLocalDay } from "../domain/quote";

const maxImages = 3;
const maxImageBytes = 12 * 1024 * 1024;
const maxText = 16000;

function byId(id: string) {
  const element = document.getElementById(id);
  if (!element) throw Error(`Missing New Tab element: ${id}`);
  return element;
}

function readImage(file: File) {
  return new Promise<{ name: string; type: string; base64: string }>(
    (resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener("load", () => {
        const base64 =
          typeof reader.result === "string"
            ? reader.result.split(",", 2)[1]
            : undefined;
        if (base64) resolve({ name: file.name, type: file.type, base64 });
        else reject(Error("Could not read image"));
      });
      reader.addEventListener("error", () => {
        reject(Error("Could not read image"));
      });
      reader.readAsDataURL(file);
    },
  );
}

const messages = {
  sent: "Sent to ChatGPT.",
  unavailable:
    "Your draft is still here. You can finish sending it in ChatGPT.",
  sign_in: "Sign in to ChatGPT to send. Your draft is still here.",
  upload_failed:
    "ChatGPT couldn’t confirm every upload. Your draft is still here.",
  uncertain:
    "Check ChatGPT before trying again. The prompt may already have been sent.",
};

export function mountNewTab() {
  const form = byId("prompt") as HTMLFormElement;
  const question = byId("question") as HTMLTextAreaElement;
  const picker = byId("images") as HTMLInputElement;
  const attach = byId("attach") as HTMLButtonElement;
  const send = byId("send") as HTMLButtonElement;
  const tray = byId("attachments") as HTMLUListElement;
  const status = byId("status");
  const feedbackActions = byId("feedback-actions");
  const copy = byId("copy") as HTMLButtonElement;
  const retry = byId("retry") as HTMLButtonElement;
  const manual = byId("manual") as HTMLButtonElement;
  const source = byId("quote-source") as HTMLAnchorElement;
  const author = document.createElement("cite");
  const line = byId("quote");
  line.append(author);
  const show = quoteDisplay(line, source, author);
  const artwork = document.querySelector<HTMLElement>(".artwork-sheet");
  const images: { file: File; url: string }[] = [];
  let sending = false;
  let uncertain = false;
  let target: number | undefined;
  let midnight: ReturnType<typeof setTimeout> | undefined;
  let updateLogoDay: ((now: Date) => void) | undefined;

  function updateQuote() {
    const now = new Date();
    const choice = readChoice();
    if (choice.page === "chat") show(choice, now);
    updateLogoDay?.(now);
    clearTimeout(midnight);
    if (!document.hidden)
      midnight = setTimeout(
        updateQuote,
        nextLocalDay(now).getTime() - now.getTime() + 25,
      );
  }

  function updateControls() {
    // Chrome keeps the virtual New Tab address. The actual document URL
    // exposes only whether the in-memory composer can safely be closed.
    const hash =
      sending || uncertain || question.value || images.length
        ? "#draft"
        : EMPTY_NEW_TAB_HASH;
    if (location.hash !== hash) history.replaceState(null, "", hash);

    send.disabled =
      sending || uncertain || (!question.value.trim() && !images.length);
    copy.hidden = manual.hidden || !question.value.trim();
    retry.hidden = !uncertain;
    feedbackActions.hidden = manual.hidden && copy.hidden && retry.hidden;
    question.readOnly = sending;
    attach.disabled = sending;
    for (const button of tray.querySelectorAll("button"))
      button.disabled = sending;
  }

  function drawImages() {
    tray.replaceChildren(
      ...images.map(({ file, url }, index) => {
        const item = document.createElement("li");
        const image = document.createElement("img");
        image.alt = file.name;
        image.src = url;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "×";
        remove.setAttribute("aria-label", `Remove ${file.name}`);
        remove.addEventListener("click", () => {
          URL.revokeObjectURL(url);
          images.splice(index, 1);
          drawImages();
          question.focus();
        });
        item.append(image, remove);
        return item;
      }),
    );
    tray.hidden = !images.length;
    updateControls();
  }

  function addFiles(files: FileList | File[]) {
    if (sending) return;
    for (const file of Array.from(files)) {
      if (!["image/png", "image/jpeg"].includes(file.type) || !file.size) {
        status.textContent = "Choose a PNG or JPEG image.";
        continue;
      }
      if (
        images.length >= maxImages ||
        images.reduce((sum, image) => sum + image.file.size, 0) + file.size >
          maxImageBytes
      ) {
        status.textContent = "Attach up to 3 images and 12 MB total.";
        break;
      }
      images.push({ file, url: URL.createObjectURL(file) });
    }
    drawImages();
  }

  question.maxLength = maxText;
  question.addEventListener("input", updateControls);
  question.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!send.disabled) form.requestSubmit();
    }
  });
  attach.addEventListener("click", () => {
    picker.click();
  });
  picker.addEventListener("change", () => {
    if (picker.files) addFiles(picker.files);
    picker.value = "";
    question.focus();
  });
  form.addEventListener("paste", (event) => {
    const files = event.clipboardData?.files;
    if (!files?.length) return;
    event.preventDefault();
    addFiles(files);
  });
  form.addEventListener("dragover", (event) => {
    if (event.dataTransfer?.types.includes("Files")) {
      event.preventDefault();
      form.toggleAttribute("data-dragging", true);
    }
  });
  form.addEventListener("dragleave", (event) => {
    if (
      !(event.relatedTarget instanceof Node) ||
      !form.contains(event.relatedTarget)
    )
      form.removeAttribute("data-dragging");
  });
  form.addEventListener("drop", (event) => {
    form.removeAttribute("data-dragging");
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    addFiles(event.dataTransfer.files);
  });
  manual.addEventListener("click", () => {
    void openChat(target).catch(() => {
      status.textContent = "Couldn’t open ChatGPT.";
    });
  });
  copy.addEventListener("click", () => {
    void navigator.clipboard.writeText(question.value).then(
      () => {
        status.textContent = "Prompt copied. Paste it into ChatGPT.";
      },
      () => {
        status.textContent =
          "Couldn’t copy the prompt. Select the text to copy it.";
      },
    );
  });
  retry.addEventListener("click", () => {
    uncertain = false;
    status.textContent =
      "Send when you’re ready to start another conversation.";
    updateControls();
    question.focus();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (send.disabled) return;
    void submit();
  });

  async function submit() {
    sending = true;
    target = undefined;
    manual.hidden = true;
    status.textContent = "Opening a new ChatGPT conversation…";
    updateControls();
    try {
      if (!(await requestChatAccess())) {
        status.textContent =
          "ChatGPT site access was declined. Your draft is still here.";
        manual.hidden = false;
        return;
      }
      if (images.length) status.textContent = "Uploading images to ChatGPT…";
      const response = await handoff({
        text: question.value.trim(),
        images: await Promise.all(images.map(({ file }) => readImage(file))),
      });
      target = response.tabId;
      status.textContent = messages[response.result];
      uncertain = response.result === "uncertain";
      manual.hidden = response.result === "sent";
      if (response.result === "sent") {
        question.value = "";
        for (const image of images.splice(0)) URL.revokeObjectURL(image.url);
        drawImages();
      }
    } catch {
      status.textContent =
        "Couldn’t prepare the prompt. Your draft is still here.";
      manual.hidden = false;
    } finally {
      sending = false;
      updateControls();
    }
  }

  document.addEventListener("visibilitychange", updateQuote);
  window.addEventListener("mods-quote", updateQuote);
  window.addEventListener("storage", (e) => {
    if (e.key === "mods.newTab.scene.v1.chat") updateQuote();
  });
  updateQuote();
  if (artwork)
    updateLogoDay = mountBackground(
      artwork,
      byId("background-panel"),
      byId("wave-toggle") as HTMLButtonElement,
      byId("background-toggle") as HTMLButtonElement,
    );
  updateControls();
}
