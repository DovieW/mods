import {
  ownAudioUrl,
  mediaUrl,
  readVoiceAudio,
  transcribeNote,
} from "../adapters/media";
import {
  voiceEnabled,
  onVoiceNoteDisabled,
  voiceSite,
  type VoiceSite,
} from "../adapters/sites";

const marker = "browser-mods-voice-note";
const waPlayer =
  'audio,[data-icon="audio-play"],[data-icon="audio-pause"],[data-icon^="ptt-play"],[data-testid="audio-play"],[aria-label="Play voice message"],[aria-label="Pause voice message"]';
const googlePlayer = "audio,mws-audio-message-part,mws-audio-player";
const googleRow = "mws-message-wrapper";
const waRow = '#main [data-id^="false_"],#main [data-id^="true_"]';
const waMenu = '[role="menu"],[data-animate-dropdown-popup="true"]';
type VoiceWindow = Window & { __browserModsVoiceNotes?: true };

function mediaRow(site: VoiceSite, element: Element) {
  const row = element.closest(site === "whatsapp" ? waRow : googleRow);
  if (!row || row.closest('[contenteditable="true"], [role="dialog"]'))
    return undefined;
  return row;
}

function rowIdentity(row: Element) {
  return (
    row.getAttribute("data-id") ??
    row.getAttribute("data-e2e-message-id") ??
    row.getAttribute("data-message-id") ??
    row.getAttribute("id")
  );
}

type Card = ReturnType<typeof mount>;
function mount(row: Element, player: Element, conversation: string) {
  const id = rowIdentity(row);
  const host = document.createElement("div");
  host.dataset["modsVoiceNote"] = marker;
  host.style.cssText =
    "display:block;flex-basis:100%;min-width:0;max-width:100%";
  const shadow = host.attachShadow({ mode: "closed" });
  const style = new CSSStyleSheet();
  style.replaceSync(`
    :host{color:inherit;font:inherit}
    section{padding:4px 0;max-width:420px;font:13px/1.45 system-ui}
    button{color:inherit;background:transparent;border:1px solid color-mix(in srgb,currentColor 34%,transparent);
      border-radius:6px;font:inherit;padding:3px 8px;cursor:pointer}
    button:hover{background:color-mix(in srgb,currentColor 10%,transparent)}
    button:focus-visible,summary:focus-visible{outline:2px solid currentColor;outline-offset:2px}
    button:disabled{opacity:.55;cursor:wait}
    p{margin:5px 0;overflow-wrap:anywhere}
    [role=status]:empty{display:none}
    details{margin:5px 0;padding:6px 8px;border-inline-start:2px solid currentColor;
      background:color-mix(in srgb,currentColor 7%,transparent);border-radius:5px}
    summary{cursor:pointer}
    .transcript{white-space:pre-wrap;max-height:24rem;overflow:auto}
  `);
  shadow.adoptedStyleSheets = [style];
  const section = document.createElement("section");
  section.setAttribute("aria-label", "Browser Mods voice note");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Transcribe voice note";
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const fallback = document.createElement("button");
  fallback.type = "button";
  fallback.textContent = "Use downloaded audio";
  fallback.hidden = true;
  const file = document.createElement("input");
  file.type = "file";
  file.accept = "audio/*,.ogg,.opus,.m4a,.mp3,.wav,.webm,.flac";
  file.hidden = true;
  section.append(button, status, fallback, file);
  shadow.append(section);
  const anchor = player.closest("mws-audio-message-part");
  if (anchor && anchor !== row) anchor.after(host);
  else row.append(host);

  let job: AbortController | undefined;
  let details: HTMLDetailsElement | undefined;
  let boundSource: string | undefined;
  const valid = () =>
    row.isConnected &&
    host.isConnected &&
    rowIdentity(row) === id &&
    (id !== null || player.isConnected) &&
    (!boundSource || mediaUrl(row) === boundSource) &&
    location.href === conversation;
  function showFallback(message: string) {
    status.textContent = message;
    fallback.hidden = false;
  }
  function show(text: string) {
    const panel = document.createElement("details");
    panel.open = true;
    const summary = document.createElement("summary");
    summary.textContent = "Transcript · Browser Mods";
    const paragraph = document.createElement("p");
    paragraph.className = "transcript";
    paragraph.dir = "auto";
    paragraph.textContent = text;
    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "Copy transcript";
    copy.addEventListener("click", (event) => {
      if (!event.isTrusted || !valid()) return;
      void navigator.clipboard.writeText(text).then(
        () => {
          status.textContent = "Transcript copied.";
        },
        () => {
          status.textContent =
            "Clipboard unavailable. You can select the transcript text.";
        },
      );
    });
    panel.append(summary, paragraph, copy);
    section.append(panel);
    details = panel;
    button.hidden = true;
  }

  async function transcribe(source?: string | File) {
    if (job || !valid()) return;
    if (details) {
      details.open = true;
      details.querySelector("summary")?.focus();
      return;
    }
    const playerSource = mediaUrl(row);
    const input = source ?? playerSource;
    if (!input) {
      showFallback(
        "Play this note to load its audio, then try again, or download this note and choose the file.",
      );
      return;
    }
    boundSource = playerSource;
    const current = new AbortController();
    job = current;
    fallback.hidden = true;
    button.disabled = true;
    status.textContent = "Transcribing…";
    try {
      const blob =
        typeof input === "string"
          ? await readVoiceAudio(input, current.signal)
          : input;
      if (!valid()) return;
      const result = await transcribeNote(blob, current.signal);
      if (!valid()) return;
      status.textContent = result.text
        ? result.saved
          ? ""
          : "The transcript is available here. Local storage did not save it."
        : "No speech found.";
      if (result.text) show(result.text);
    } catch (error) {
      if (valid() && !current.signal.aborted)
        showFallback(
          error instanceof Error
            ? error.message
            : "Couldn’t transcribe this voice note.",
        );
    } finally {
      if (job === current) job = undefined;
      button.disabled = false;
    }
  }
  button.addEventListener("click", (event) => {
    if (event.isTrusted) void transcribe();
  });
  fallback.addEventListener("click", (event) => {
    if (!event.isTrusted || !valid()) return;
    status.textContent = "Choose the audio file you downloaded for this note.";
    file.click();
  });
  file.addEventListener("change", (event) => {
    const chosen = file.files?.[0];
    file.value = "";
    if (event.isTrusted && chosen) void transcribe(chosen);
  });
  return {
    valid,
    transcribe,
    hasText: () => !!details,
    remove() {
      job?.abort();
      host.remove();
    },
  };
}

export async function startVoiceNotes() {
  const page = window as VoiceWindow;
  if (page.__browserModsVoiceNotes || page.top !== page) return;
  const initial =
    location.origin === "https://messages.google.com"
      ? "messages"
      : voiceSite(location.href);
  if (!initial) return;
  const site: VoiceSite = initial;
  page.__browserModsVoiceNotes = true;
  if (!(await voiceEnabled(site).catch(() => false))) {
    delete page.__browserModsVoiceNotes;
    return;
  }
  const selector = site === "whatsapp" ? waPlayer : googlePlayer;
  const notes = new Map<Element, Card>();
  const dirty = new Set<Element>();
  let conversation = location.href;
  let scheduled = 0;
  let menuOwner: Element | undefined;
  let oldMenus = new Set<Element>();
  let menuButton: HTMLButtonElement | undefined;
  let menuExtension: HTMLElement | undefined;

  function track(element: Element) {
    const row = mediaRow(site, element);
    if (row) dirty.add(row);
    if (!element.matches(`[data-mods-voice-note="${marker}"]`)) {
      for (const match of element.querySelectorAll(selector)) {
        const owner = mediaRow(site, match);
        if (owner) dirty.add(owner);
      }
    }
  }

  function updateMenu() {
    if (!menuOwner?.isConnected || menuButton?.isConnected) return;
    const card = notes.get(menuOwner);
    if (!card?.valid()) return;
    const controls = new Set(
      [...document.querySelectorAll(waMenu)]
        .filter((menu) => !oldMenus.has(menu) && menu.getClientRects().length)
        .flatMap((menu) => [
          ...menu.querySelectorAll('[role="menuitem"], button, a[download]'),
        ])
        .filter(
          (item) =>
            item.textContent.trim() === "Download" ||
            item.hasAttribute("download") ||
            !!item.querySelector('[data-icon*="download"]'),
        ),
    );
    const [control] = controls;
    if (controls.size !== 1 || !control) return;
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.textContent = card.hasText()
      ? "Show transcript"
      : "Transcribe voice note";
    button.style.cssText =
      "display:block;width:100%;text-align:start;padding:9px 14px;color:inherit;background:transparent;border:0;font:inherit;cursor:pointer";
    button.addEventListener("click", (event) => {
      if (!event.isTrusted || !card.valid()) return;
      event.stopPropagation();
      const url =
        control instanceof HTMLAnchorElement && control.hasAttribute("download")
          ? ownAudioUrl(control.href)
          : undefined;
      menuExtension?.remove();
      menuOwner = undefined;
      void card.transcribe(url);
    });
    const li = control.closest("li");
    if (li?.parentElement) {
      const item = document.createElement("li");
      item.style.listStyle = "none";
      item.append(button);
      li.after(item);
      menuExtension = item;
    } else {
      control.after(button);
      menuExtension = button;
    }
    menuButton = button;
  }

  function flush() {
    scheduled = 0;
    if (conversation !== location.href) {
      conversation = location.href;
      menuExtension?.remove();
      menuOwner = undefined;
      const root = thread();
      if (root && voiceSite(conversation) === site) track(root);
    }
    for (const [row, card] of notes) {
      if (!card.valid()) {
        card.remove();
        notes.delete(row);
        if (row.isConnected) dirty.add(row);
      }
    }
    if (voiceSite(conversation) === site) {
      for (const row of dirty) {
        const player = row.querySelector(selector);
        if (player && row.isConnected && !notes.has(row))
          notes.set(row, mount(row, player, conversation));
      }
    }
    dirty.clear();
    if (site === "whatsapp") updateMenu();
  }
  function schedule() {
    if (!scheduled) scheduled = requestAnimationFrame(flush);
  }
  function click(event: Event) {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const node = event.target;
    if (menuButton?.contains(node)) return;
    menuExtension?.remove();
    menuOwner = undefined;
    const trigger = node.closest(
      '[data-icon$="down-context"],[aria-haspopup="menu"],[data-testid="msg-menu"]',
    );
    if (!trigger) return;
    menuOwner = mediaRow(site, trigger);
    oldMenus = new Set(document.querySelectorAll(waMenu));
    schedule();
  }
  function thread() {
    return site === "whatsapp"
      ? document.getElementById("main")
      : (document.querySelector(
          "mws-messages-list, mws-conversation-container",
        ) ?? document.body);
  }
  let observed = thread();
  const observer = new MutationObserver((records) => {
    const next = thread();
    if (next !== observed) {
      observed = next;
      if (next) track(next);
      schedule();
    }
    for (const record of records) {
      if (!observed?.contains(record.target)) continue;
      if (record.target instanceof Element) {
        const row = mediaRow(site, record.target);
        if (row) dirty.add(row);
        if (record.type === "attributes" && row) track(record.target);
      }
      for (const added of record.addedNodes)
        if (added instanceof Element) track(added);
      if (dirty.size || record.removedNodes.length) schedule();
    }
    if (menuOwner || location.href !== conversation) schedule();
  });
  function stop() {
    observer.disconnect();
    cancelAnimationFrame(scheduled);
    document.removeEventListener("click", click, true);
    unwatch();
    menuExtension?.remove();
    for (const card of notes.values()) card.remove();
    notes.clear();
    dirty.clear();
    delete page.__browserModsVoiceNotes;
  }
  const unwatch = onVoiceNoteDisabled(site, stop);
  if (site === "whatsapp") document.addEventListener("click", click, true);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      "src",
      "data-id",
      "data-e2e-message-id",
      "data-message-id",
      "id",
    ],
  });
  if (observed && voiceSite(conversation) === site) track(observed);
  schedule();
}
