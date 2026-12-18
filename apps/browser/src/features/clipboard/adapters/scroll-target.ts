import type { PanelWindow } from "./full-page-panel";

type ScrollSession = {
  root: Element;
  nested: boolean;
  positionHeaders: (top: number) => void;
  restore: () => void;
};
type CaptureWindow = PanelWindow & { __modsScrollSession?: ScrollSession };

// Each exported function is serialized into the isolated world. Hit testing
// finds the dominant scroll area without walking every node on a long page.
export function scrollMetrics(prepare = false) {
  const page = window as CaptureWindow;
  if (prepare) page.__modsScrollSession?.restore();
  const html = document.documentElement;
  const outer = document.scrollingElement ?? html;
  const w = html.clientWidth,
    h = html.clientHeight;
  const samples = new Map<Element, number>();
  const pinned = new Set<HTMLElement>();
  for (const px of [0.18, 0.38, 0.5, 0.62, 0.82]) {
    for (const py of [0.015, 0.2, 0.5, 0.8, 0.985]) {
      let node =
        document
          .elementsFromPoint(w * px, h * py)
          .find((el) => el !== page.__modsFullPagePanel) ?? null;
      while (node && node !== outer && node !== html) {
        const style = getComputedStyle(node);
        if (
          prepare &&
          node instanceof HTMLElement &&
          (style.position === "sticky" || style.position === "fixed")
        )
          pinned.add(node);
        if (
          node instanceof HTMLIFrameElement ||
          (node.scrollHeight > node.clientHeight + 2 &&
            /^(auto|scroll|overlay)$/.test(style.overflowY))
        ) {
          samples.set(node, (samples.get(node) ?? 0) + 1);
        }
        node = node.parentElement;
      }
    }
  }
  let root = outer;
  if (
    outer.scrollHeight <= h + 2 ||
    getComputedStyle(html).overflowY === "hidden"
  ) {
    const candidates = [...samples]
      .filter(
        ([el, count]) =>
          count >= 6 &&
          el.clientWidth >= w * 0.36 &&
          el.clientHeight >= h * 0.4,
      )
      .sort((a, b) => b[1] - a[1]);
    const first = candidates[0];
    if (first) {
      if (first[0] instanceof HTMLIFrameElement)
        return {
          error:
            "The main content is embedded. Open its frame in a tab to capture it.",
        };
      if (
        candidates.some(
          ([el, count]) =>
            el !== first[0] &&
            count === first[1] &&
            !first[0].contains(el) &&
            !el.contains(first[0]),
        )
      )
        return {
          error:
            "Multiple scrolling panels are visible. Expand the panel you want to capture.",
        };
      root = first[0];
    }
  }
  const nested = root !== outer;
  const originalX = root.scrollLeft,
    originalY = root.scrollTop;
  if (nested) {
    const rect = root.getBoundingClientRect();
    if (
      rect.left < -1 ||
      rect.top < -1 ||
      rect.right > w + 1 ||
      rect.bottom > h + 1 ||
      Math.abs(rect.width - (root as HTMLElement).offsetWidth) > 1
    )
      return {
        error:
          "The scrolling panel is clipped or scaled. Fit the panel in the window and retry.",
      };
  }
  if (prepare) {
    if (nested) {
      // A small sticky toolbar in a panel can fall between viewport samples.
      const box = root.getBoundingClientRect();
      for (const py of [
        box.top + root.clientTop + 2,
        box.bottom - root.clientTop - 2,
      ]) {
        for (const el of document.elementsFromPoint(
          box.left + box.width / 2,
          py,
        )) {
          if (
            el instanceof HTMLElement &&
            root.contains(el) &&
            getComputedStyle(el).position === "sticky"
          )
            pinned.add(el);
        }
      }
    }
    const saved: (() => void)[] = [];
    const headers: { node: HTMLElement; bottom: boolean }[] = [];
    function remember(node: HTMLElement, property: string, value?: string) {
      const old = node.style.getPropertyValue(property);
      const priority = node.style.getPropertyPriority(property);
      saved.push(() => {
        node.style.setProperty(property, old, priority);
      });
      if (value) node.style.setProperty(property, value, "important");
    }
    if (root instanceof HTMLElement) remember(root, "scroll-snap-type", "none");
    for (const node of pinned) {
      if (
        node === root ||
        node.contains(root) ||
        node === page.__modsFullPagePanel ||
        node.dataset.browserModsNotice !== undefined
      )
        continue;
      const box = node.getBoundingClientRect();
      if (
        box.height > root.clientHeight * 0.35 ||
        box.width < root.clientWidth * 0.3
      )
        continue;
      if (getComputedStyle(node).position === "sticky") {
        remember(node, "top", "auto");
        remember(node, "bottom", "auto");
      } else {
        remember(node, "visibility");
        headers.push({ node, bottom: box.top > h / 2 });
      }
    }
    function restore() {
      clearTimeout(timeout);
      window.removeEventListener("pagehide", restore);
      delete page.__modsScrollSession;
      for (const undo of saved) undo();
      root.scrollTo({ left: originalX, top: originalY, behavior: "instant" });
      if (page.__modsFullPagePanel) page.__modsFullPagePanel.style.opacity = "";
    }
    const timeout = setTimeout(restore, 125000);
    window.addEventListener("pagehide", restore, { once: true });
    page.__modsScrollSession = {
      root,
      nested,
      restore,
      positionHeaders(top) {
        for (const { node, bottom } of headers) {
          const visible = bottom
            ? top + root.clientHeight >= root.scrollHeight
            : top === 0;
          node.style.setProperty(
            "visibility",
            visible ? "visible" : "hidden",
            "important",
          );
        }
      },
    };
  }
  return {
    nested,
    width: Math.max(root.scrollWidth, root.clientWidth),
    height: Math.max(root.scrollHeight, root.clientHeight),
    viewportWidth: root.clientWidth,
    viewportHeight: root.clientHeight,
    lazy: !!root.querySelector(
      'img[loading=lazy]:not([src^="data:"]),iframe[loading=lazy],[data-src]',
    ),
    scale: window.devicePixelRatio,
  };
}

export async function moveViewport(x: number, y: number) {
  const page = window as CaptureWindow;
  const session = page.__modsScrollSession;
  if (!session) return;
  const { root, nested } = session;
  root.scrollTo({ left: x, top: y, behavior: "instant" });
  session.positionHeaders(y);
  await new Promise<void>((resolve) => setTimeout(resolve, 90));
  // Give newly visible lazy images a bounded chance to finish decoding.
  const pending = new Set<HTMLImageElement>();
  for (const px of [0.2, 0.5, 0.8])
    for (const py of [0.2, 0.5, 0.8]) {
      const el = document.elementFromPoint(innerWidth * px, innerHeight * py);
      if (el instanceof HTMLImageElement && !el.complete) pending.add(el);
    }
  if (pending.size)
    await Promise.race([
      Promise.allSettled([...pending].map((img) => img.decode())),
      new Promise<void>((resolve) => setTimeout(resolve, 800)),
    ]);
  if (!root.isConnected || page.__modsScrollSession !== session) return;
  const host = page.__modsFullPagePanel;
  if (host) host.style.opacity = "0";
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        resolve();
      }),
    ),
  );
  const rect = root.getBoundingClientRect();
  return {
    x: root.scrollLeft,
    y: root.scrollTop,
    offsetX: nested ? rect.left + root.clientLeft : 0,
    offsetY: nested ? rect.top + root.clientTop : 0,
    viewportWidth: root.clientWidth,
    viewportHeight: root.clientHeight,
    width: root.scrollWidth,
    height: root.scrollHeight,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    bitmapWidth: innerWidth,
    bitmapHeight: innerHeight,
    scale: devicePixelRatio,
  };
}

export function restoreViewport() {
  (window as CaptureWindow).__modsScrollSession?.restore();
}
