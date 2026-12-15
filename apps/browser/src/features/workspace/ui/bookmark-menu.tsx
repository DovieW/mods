import { useLayoutEffect, useRef } from "react";
import { FolderOpen, Link, Globe, Copy } from "lucide-react";
import type { BookmarkAction } from "../../../contracts/quick-bookmark";
import type { Result } from "./model";

export type MenuTarget = { anchor: HTMLButtonElement; result: Result };
export function BookmarkMenu({
  target,
  dismiss,
  choose,
}: {
  target: MenuTarget;
  dismiss: () => void;
  choose: (action: BookmarkAction) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const anchor = target.anchor.getBoundingClientRect();
    menu.showPopover();
    menu.style.left =
      String(Math.max(4, anchor.right - menu.offsetWidth)) + "px";
    menu.style.top =
      String(
        Math.max(
          4,
          anchor.bottom + menu.offsetHeight + 4 > window.innerHeight
            ? anchor.top - menu.offsetHeight - 4
            : anchor.bottom + 4,
        ),
      ) + "px";
    menu.querySelector("button")?.focus({ preventScroll: true });
    function hide() {
      if (!menu?.matches(":popover-open")) dismiss();
    }
    function scroll(event: Event) {
      if (event.target !== menu) menu?.hidePopover();
    }
    menu.addEventListener("toggle", hide);
    window.addEventListener("scroll", scroll, true);
    return () => {
      menu.removeEventListener("toggle", hide);
      window.removeEventListener("scroll", scroll, true);
      menu.hidePopover();
    };
  }, [target]);
  const folder = target.result.bookmark?.folder;
  const items = [
    [
      "manager",
      folder ? "Open folder in manager" : "Show in bookmark manager",
      FolderOpen,
    ],
    ...(folder
      ? [["copy-path", "Copy folder path", Copy] as const]
      : [
          ["copy-url", "Copy URL", Link] as const,
          ["copy-domain", "Copy domain", Globe] as const,
        ]),
  ] as const;
  return (
    <div
      role="menu"
      aria-label={target.result.label}
      className="bookmark-menu"
      ref={ref}
      popover="auto"
      onKeyDown={(event) => {
        const buttons = Array.from(
          event.currentTarget.querySelectorAll("button"),
        );
        const index = buttons.indexOf(event.target as HTMLButtonElement);
        if (event.key === "Escape" || event.key === "Tab") {
          event.preventDefault();
          event.stopPropagation();
          dismiss();
          return;
        }
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          buttons[
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? buttons.length - 1
                : (index +
                    (event.key === "ArrowDown" ? 1 : -1) +
                    buttons.length) %
                  buttons.length
          ]?.focus();
        }
      }}
    >
      {items.map(([action, label, Icon]) => (
        <button
          type="button"
          role="menuitem"
          key={action}
          onClick={() => {
            choose(action);
          }}
        >
          <Icon aria-hidden="true" size={16} />
          {label}
        </button>
      ))}
    </div>
  );
}
