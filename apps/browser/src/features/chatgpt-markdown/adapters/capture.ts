import type {
  ChatgptCapture,
  ChatgptMessage,
  chatgptExportLimits,
} from "../../../contracts/chatgpt-markdown";

// Chrome serializes the function into the target tab's isolated world.
export async function captureConversation(
  address: string,
  limits: typeof chatgptExportLimits,
): Promise<ChatgptCapture> {
  const roleSelector =
    '[data-message-author-role="user"], [data-message-author-role="assistant"]';
  const turnSelector = '[data-testid^="conversation-turn-"], [data-turn-id]';
  const turnShellSelector =
    ':is([data-turn-id], [data-testid^="conversation-turn-"]):is([data-turn="user"], [data-turn="assistant"])';
  const stopSelector =
    '[data-testid="stop-button"], [data-testid="stop-generating-button"], button[aria-label="Stop generating"], form button[aria-label="Stop"]';
  const deadline = performance.now() + limits.durationMs;
  const nodeKeys = new WeakMap<HTMLElement, number>();
  let nextKey = 0;

  function shown(element: Element) {
    return (
      !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
      element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility === "visible"
    );
  }

  function stillHere() {
    return location.href === address && document.visibilityState === "visible";
  }

  function streaming() {
    return Array.from(document.querySelectorAll(stopSelector)).some(shown);
  }

  if (!stillHere()) return { error: "chatgpt_export_changed" };
  if (streaming()) return { error: "chatgpt_export_streaming" };

  const first = Array.from(
    document.querySelectorAll<HTMLElement>(roleSelector),
  ).find(shown);
  const main = first?.closest("main");
  if (!main || !first) return { error: "chatgpt_export_empty" };
  const thread = main;

  let scrollParent = first.parentElement;
  while (
    scrollParent &&
    !(
      /^(auto|scroll)$/.test(getComputedStyle(scrollParent).overflowY) &&
      scrollParent.scrollHeight > scrollParent.clientHeight + 2
    )
  )
    scrollParent = scrollParent.parentElement;
  const scroller = scrollParent ?? document.scrollingElement;
  const originalTop = scroller?.scrollTop ?? 0;
  const bottom = () =>
    scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : 0;
  function scrollTo(top: number) {
    scroller?.scrollTo({ top, behavior: "instant" });
  }

  function turnKey(turn: HTMLElement | null) {
    return turn?.dataset.turnId || turn?.dataset.testid;
  }

  function visibleMessages() {
    const seen = new Set<string>();
    const turnOffsets = new Map<string, number>();
    return Array.from(thread.querySelectorAll<HTMLElement>(roleSelector))
      .filter(
        (element) =>
          !element.parentElement?.closest(roleSelector) && shown(element),
      )
      .flatMap((element) => {
        const role =
          element.dataset.messageAuthorRole === "user" ? "user" : "assistant";
        const messageId = element.dataset.messageId;
        const turn =
          element.closest<HTMLElement>(turnShellSelector) ??
          element.closest<HTMLElement>(turnSelector);
        const turnId = turnKey(turn);
        let key: string;
        if (messageId) key = `message:${role}:${messageId}`;
        else if (turnId) {
          const group = `${turnId}:${role}`;
          const offset = turnOffsets.get(group) ?? 0;
          turnOffsets.set(group, offset + 1);
          key = `turn:${group}:${offset}`;
        } else {
          let nodeKey = nodeKeys.get(element);
          if (nodeKey === undefined) {
            nodeKey = ++nextKey;
            nodeKeys.set(element, nodeKey);
          }
          // Without a page identity, detect a virtual list recycling the node.
          const contents = element.textContent;
          key = `node:${nodeKey}:${contents.length}:${contents.slice(0, 32)}:${contents.slice(-32)}`;
        }
        if (seen.has(key)) return [];
        seen.add(key);
        return [
          { key, role, element, turnId, turnIndex: turn?.dataset.testid },
        ] as const;
      });
  }

  type Slice = ReturnType<typeof visibleMessages>;
  const keys: string[] = [];
  const indexByKey = new Map<string, number>();
  const expectedTurns = new Set<string>();
  const capturedTurns = new Set<string>();
  const messages: ChatgptMessage[] = [];
  let characters = 0;
  let tooLarge = false;
  const interaction = { interrupted: false };
  const interrupt = () => {
    interaction.interrupted = true;
  };
  const position = () => scroller?.scrollTop ?? 0;
  const sameKeys = (a: Slice, b: Slice) =>
    a.length === b.length && a.every(({ key }, index) => key === b[index]?.key);
  const invalid = () =>
    !stillHere() || !thread.isConnected || interaction.interrupted;

  function inViewport(element: Element) {
    const viewport =
      scroller === document.scrollingElement
        ? { top: 0, bottom: innerHeight }
        : scroller?.getBoundingClientRect();
    if (!viewport) return true;
    const box = element.getBoundingClientRect();
    return box.bottom > viewport.top && box.top < viewport.bottom;
  }

  function readAt(top: number, boundary?: "start" | "end") {
    const remaining = Math.min(1000, deadline - performance.now());
    if (remaining <= 0) return Promise.resolve(undefined);
    return new Promise<Slice | undefined>((resolve) => {
      let settled: ReturnType<typeof setTimeout> | undefined;
      let earliest = performance.now() + 120;
      const observer = new MutationObserver(settle);
      const timeout = setTimeout(() => {
        finish();
      }, remaining);
      function finish(slice?: Slice) {
        observer.disconnect();
        clearTimeout(settled);
        clearTimeout(timeout);
        resolve(slice);
      }
      function check() {
        if (invalid() || streaming()) {
          finish();
          return;
        }
        const edge =
          boundary === "start" ? 0 : boundary === "end" ? bottom() : undefined;
        if (edge !== undefined && Math.abs(position() - edge) > 2) {
          // A newly loaded prefix or suffix can shift the scroll boundary.
          scrollTo(edge);
          if (Math.abs(position() - edge) <= 2) {
            earliest = performance.now() + 120;
            settle();
          }
          return;
        }
        const loading = Array.from(
          thread.querySelectorAll(
            '[data-testid="conversation-turn-skeleton"], [data-testid="thread-loading"], [data-turn-id][aria-busy="true"]',
          ),
        ).some((element) => shown(element) && inViewport(element));
        const current = visibleMessages();
        if (loading || !current.some(({ element }) => inViewport(element)))
          return;
        for (const shell of thread.querySelectorAll<HTMLElement>(
          turnShellSelector,
        )) {
          const id = turnKey(shell);
          if (id && shown(shell)) expectedTurns.add(id);
        }
        if (expectedTurns.size > limits.turns) {
          tooLarge = true;
          finish();
          return;
        }
        finish(current);
      }
      function settle() {
        clearTimeout(settled);
        settled = setTimeout(check, Math.max(60, earliest - performance.now()));
      }
      observer.observe(thread, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: [
          "aria-busy",
          "aria-hidden",
          "hidden",
          "data-message-id",
        ],
      });
      scrollTo(top);
      settle();
    });
  }

  function append(slice: Slice) {
    const first = slice[0];
    if (!first) return false;
    const start = keys.length ? indexByKey.get(first.key) : 0;
    if (start === undefined) return false;
    for (const [offset, { key }] of slice.entries()) {
      const index = start + offset;
      if (index < keys.length ? keys[index] !== key : indexByKey.has(key))
        return false;
    }
    for (const { key, role, element, turnId } of slice.slice(
      keys.length - start,
    )) {
      const html = element.innerHTML;
      characters += html.length;
      if (keys.length >= limits.turns || characters > limits.characters) {
        tooLarge = true;
        return false;
      }
      indexByKey.set(key, keys.length);
      keys.push(key);
      messages.push({ role, html });
      if (turnId && html.trim()) capturedTurns.add(turnId);
    }
    return true;
  }

  function failed(): ChatgptCapture {
    if (invalid()) return { error: "chatgpt_export_changed" };
    if (streaming()) return { error: "chatgpt_export_streaming" };
    return {
      error: tooLarge ? "chatgpt_export_size" : "chatgpt_export_incomplete",
    };
  }

  window.addEventListener("wheel", interrupt, { capture: true, passive: true });
  window.addEventListener("pointerdown", interrupt, {
    capture: true,
    passive: true,
  });
  try {
    const start = await readAt(0, "start");
    if (!start || !append(start)) return failed();
    const firstNumber = /^conversation-turn-(\d+)$/.exec(
      start[0]?.turnIndex ?? "",
    )?.[1];
    if (firstNumber && Number(firstNumber) > 2) return failed();
    if (bottom() > 2) {
      const end = await readAt(bottom(), "end");
      if (!end) return failed();
      if (!sameKeys(start, end)) {
        const beginning = await readAt(0, "start");
        if (!beginning || !sameKeys(start, beginning)) return failed();
        while (bottom() - position() > 2) {
          const previousTop = position();
          const step = Math.max(1, (scroller?.clientHeight ?? 0) * 0.65);
          const nextTop = Math.min(bottom(), previousTop + step);
          const slice = await readAt(
            nextTop,
            nextTop === bottom() ? "end" : undefined,
          );
          if (!slice || position() <= previousTop || !append(slice))
            return failed();
        }
        if (end.at(-1)?.key !== keys.at(-1)) return failed();
      }
    }
    if (invalid() || streaming()) return failed();
    if (Array.from(expectedTurns).some((id) => !capturedTurns.has(id)))
      return failed();
    const title = document.title
      .replace(/^◌\s*/, "")
      .replace(/\s*[–—|-]\s*ChatGPT$/i, "")
      .trim()
      .slice(0, 200);
    return { snapshot: { title: title || "ChatGPT conversation", messages } };
  } finally {
    window.removeEventListener("wheel", interrupt, true);
    window.removeEventListener("pointerdown", interrupt, true);
    if (
      !interaction.interrupted &&
      stillHere() &&
      thread.isConnected &&
      position() !== originalTop
    )
      scrollTo(originalTop);
  }
}
