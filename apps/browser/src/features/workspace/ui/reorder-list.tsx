import { ChevronDown, ChevronUp, GripVertical } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

type Item = { id: string; label: string };
type Controls = { grip: ReactNode; arrows: ReactNode };
type Positions = Map<string, number>;

export function ReorderList<T extends Item>({
  items,
  label,
  rowClass,
  disabled = false,
  move,
  render,
}: {
  items: T[];
  label: string;
  rowClass: string;
  disabled?: boolean;
  move: (id: string, index: number) => Promise<unknown>;
  render: (item: T, controls: Controls) => ReactNode;
}) {
  const list = useRef<HTMLOListElement>(null);
  const [announcement, announce] = useState("");
  const movement = useRef<{
    positions: Positions;
    id: string;
    index: number;
    label: string;
    focus?: HTMLElement | undefined;
  }>(undefined);
  const signature = JSON.stringify(items.map(({ id }) => id));
  const current = useRef({ disabled, items, move });
  useLayoutEffect(() => {
    current.current = { disabled, items, move };
  });

  function commit(id: string, index: number, positions?: Positions) {
    const { items, disabled, move } = current.current;
    const item = items.find((item) => item.id === id);
    if (
      !item ||
      disabled ||
      index < 0 ||
      index >= items.length ||
      items[index]?.id === id
    )
      return;
    const node = list.current;
    if (!node) return;
    const focus = document.activeElement;
    announce("");
    const next = {
      positions: positions ?? locate(node),
      id,
      index,
      label: item.label,
      focus:
        focus instanceof HTMLElement && node.contains(focus)
          ? focus
          : undefined,
    };
    movement.current = next;
    void move(id, index).then(
      (result) => {
        if (result === false && movement.current === next)
          movement.current = undefined;
      },
      () => {
        if (movement.current === next) movement.current = undefined;
      },
    );
  }
  const commitMove = useRef(commit);
  useLayoutEffect(() => {
    commitMove.current = commit;
  });

  useLayoutEffect(() => {
    const node = list.current;
    const next = movement.current;
    if (!node || !next || current.current.items[next.index]?.id !== next.id)
      return;
    movement.current = undefined;
    const rows = entries(node);
    const row = rows.find((row) => row.dataset.reorderItem === next.id);
    row?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (
      next.focus &&
      (!document.activeElement ||
        document.activeElement === document.body ||
        row?.contains(document.activeElement))
    ) {
      const focus =
        next.focus.isConnected && !next.focus.matches(":disabled")
          ? next.focus
          : row?.querySelector<HTMLButtonElement>("[data-reorder-grip]");
      focus?.focus({ preventScroll: true });
    }
    if (matchMedia("(prefers-reduced-motion: no-preference)").matches) {
      const rects = rows.map(
        (item) =>
          [item, item.getBoundingClientRect().top + window.scrollY] as const,
      );
      for (const [item, top] of rects) {
        const old = next.positions.get(item.dataset.reorderItem ?? "");
        if (old === undefined || old === top) continue;
        item.animate(
          [{ translate: `0 ${old - top}px` }, { translate: "0 0" }],
          { duration: 180, easing: "cubic-bezier(.2,.8,.2,1)" },
        );
      }
    }
    announce(
      `${next.label} moved to position ${next.index + 1} of ${rows.length}.`,
    );
  }, [signature]);

  useEffect(() => {
    const node = list.current;
    if (!node || disabled) return;
    return trackDrag(
      node,
      (id, index, positions) => {
        commitMove.current(id, index, positions);
      },
      () => {
        announce("Reorder cancelled.");
      },
    );
  }, [signature, disabled]);

  return (
    <>
      <ol ref={list} className="reorder-list" aria-label={label}>
        {items.map((item, index) => (
          <li
            key={item.id}
            className={`reorder-row ${rowClass}`}
            data-reorder-item={item.id}
          >
            {render(item, {
              grip: (
                <button
                  type="button"
                  data-reorder-grip=""
                  className="reorder-grip"
                  disabled={items.length < 2}
                  aria-disabled={disabled || undefined}
                  aria-label={`Reorder ${item.label}`}
                  title="Drag to reorder · Alt+↑ or Alt+↓"
                  aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                  onKeyDown={(event) => {
                    if (
                      !event.altKey ||
                      (event.key !== "ArrowUp" && event.key !== "ArrowDown")
                    )
                      return;
                    event.preventDefault();
                    commit(item.id, index + (event.key === "ArrowUp" ? -1 : 1));
                  }}
                >
                  <GripVertical aria-hidden="true" />
                </button>
              ),
              arrows: (
                <div className="popup-editor-reorder">
                  <button
                    type="button"
                    disabled={index === 0}
                    aria-disabled={disabled || undefined}
                    aria-label={`Move ${item.label} up`}
                    title="Move up"
                    onClick={() => {
                      commit(item.id, index - 1);
                    }}
                  >
                    <ChevronUp aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={index + 1 === items.length}
                    aria-disabled={disabled || undefined}
                    aria-label={`Move ${item.label} down`}
                    title="Move down"
                    onClick={() => {
                      commit(item.id, index + 1);
                    }}
                  >
                    <ChevronDown aria-hidden="true" />
                  </button>
                </div>
              ),
            })}
          </li>
        ))}
      </ol>
      <span className="reorder-status" role="status">
        {announcement}
      </span>
    </>
  );
}

function entries(list: HTMLOListElement) {
  return Array.from(
    list.querySelectorAll<HTMLElement>(":scope > [data-reorder-item]"),
  );
}

function locate(list: HTMLOListElement): Positions {
  return new Map(
    entries(list).map((row) => [
      row.dataset.reorderItem ?? "",
      row.getBoundingClientRect().top + window.scrollY,
    ]),
  );
}

function trackDrag(
  list: HTMLOListElement,
  move: (id: string, index: number, positions: Positions) => void,
  cancel: () => void,
) {
  const lifetime = new AbortController();
  type Drag = {
    handle: HTMLButtonElement;
    row: HTMLElement;
    pointer: number;
    id: string;
    from: number;
    to: number;
    grab: number;
    y: number;
    x: number;
    rows: HTMLElement[];
    top: number;
    listTop: number;
    lastFrame: number;
    frame: number;
    active: boolean;
  };
  let drag: Drag | undefined;

  function draw(time: number, scroll: boolean) {
    if (!drag?.active) return;
    const state = drag;
    const rect = list.getBoundingClientRect();
    const edge = Math.min(70, window.innerHeight / 4);
    const nearEdge =
      state.y < edge
        ? state.y - edge
        : Math.max(0, state.y - window.innerHeight + edge);
    if (scroll && nearEdge && state.lastFrame) {
      const distance = Math.min(1, Math.max(-1, nearEdge / edge));
      window.scrollBy(
        0,
        Math.sign(distance) *
          distance ** 2 *
          Math.min(32, time - state.lastFrame),
      );
    }
    state.lastFrame = time;
    const box = scroll && nearEdge ? list.getBoundingClientRect() : rect;
    const offset = state.y - state.grab - state.top - (box.top - state.listTop);
    state.row.style.setProperty("--reorder-translate", `${offset}px`);
    const others = state.rows.filter((row) => row !== state.row);
    const y = state.y - box.top;
    const index = others.findIndex(
      (row) => y < row.offsetTop + row.offsetHeight / 2,
    );
    state.to = index < 0 ? others.length : index;
    const valid = state.x >= box.left - 24 && state.x <= box.right + 24;
    list.toggleAttribute(
      "data-reorder-target",
      valid && state.to !== state.from,
    );
    if (valid && state.to !== state.from) {
      const after = others[state.to];
      const previous = others[state.to - 1];
      const position =
        previous && state.to > state.from
          ? previous.offsetTop + previous.offsetHeight
          : (after?.offsetTop ?? box.height);
      list.style.setProperty("--reorder-marker", `${position}px`);
    }
  }

  function tick(time: number) {
    if (!drag?.active) return;
    draw(time, true);
    drag.frame = requestAnimationFrame(tick);
  }

  function clear(didCancel = false) {
    const state = drag;
    if (!state) return;
    drag = undefined;
    cancelAnimationFrame(state.frame);
    list.removeAttribute("data-reorder-target");
    list.style.removeProperty("--reorder-marker");
    state.row.removeAttribute("data-reorder-active");
    state.row.style.removeProperty("--reorder-translate");
    document.documentElement.classList.remove("reorder-dragging");
    if (state.handle.hasPointerCapture(state.pointer))
      state.handle.releasePointerCapture(state.pointer);
    if (didCancel && state.active) cancel();
  }

  list.addEventListener(
    "pointerdown",
    (event) => {
      if (
        drag ||
        !event.isPrimary ||
        event.button !== 0 ||
        !(event.target instanceof Element)
      )
        return;
      const handle = event.target.closest<HTMLButtonElement>(
        "[data-reorder-grip]",
      );
      const row = handle?.closest<HTMLElement>("[data-reorder-item]");
      const id = row?.dataset.reorderItem;
      if (
        !row ||
        !handle ||
        !id ||
        handle.disabled ||
        handle.getAttribute("aria-disabled") === "true"
      )
        return;
      const rows = entries(list);
      const from = rows.indexOf(row);
      if (from < 0) return;
      const rect = row.getBoundingClientRect();
      drag = {
        handle,
        row,
        pointer: event.pointerId,
        id,
        from,
        to: from,
        grab: event.clientY - rect.top,
        y: event.clientY,
        x: event.clientX,
        rows,
        top: rect.top,
        listTop: list.getBoundingClientRect().top,
        lastFrame: 0,
        frame: 0,
        active: false,
      };
      handle.setPointerCapture(event.pointerId);
    },
    { signal: lifetime.signal },
  );

  list.addEventListener(
    "pointermove",
    (event) => {
      if (!drag || event.pointerId !== drag.pointer) return;
      if (!drag.active) {
        if (Math.hypot(event.clientY - drag.y, event.clientX - drag.x) < 5)
          return;
        drag.active = true;
        drag.row.setAttribute("data-reorder-active", "");
        document.documentElement.classList.add("reorder-dragging");
        drag.frame = requestAnimationFrame(tick);
      }
      drag.x = event.clientX;
      drag.y = event.clientY;
    },
    { signal: lifetime.signal },
  );

  list.addEventListener(
    "pointerup",
    (event) => {
      if (!drag || event.pointerId !== drag.pointer) return;
      const state = drag;
      state.x = event.clientX;
      state.y = event.clientY;
      draw(performance.now(), false);
      const changed = list.hasAttribute("data-reorder-target");
      const positions = changed ? locate(list) : undefined;
      clear(state.active && !changed && state.to !== state.from);
      if (positions) move(state.id, state.to, positions);
    },
    { signal: lifetime.signal },
  );

  for (const type of ["pointercancel", "lostpointercapture"] as const)
    list.addEventListener(
      type,
      (event) => {
        if (event.pointerId === drag?.pointer) clear(true);
      },
      { signal: lifetime.signal },
    );

  // Early interception also works if the pointer is outside Options on Escape.
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape" || !drag) return;
      event.preventDefault();
      event.stopPropagation();
      clear(true);
    },
    { capture: true, signal: lifetime.signal },
  );

  return () => {
    clear();
    lifetime.abort();
  };
}
