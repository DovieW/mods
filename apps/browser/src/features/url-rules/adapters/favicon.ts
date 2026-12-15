const iconSelector = 'link[rel~="icon" i]';

export function faviconDecoration() {
  const originalLinks = new Map<HTMLLinkElement, string>();
  const replacement = document.createElement("link");
  replacement.rel = "icon";
  replacement.referrerPolicy = "no-referrer";
  let address: string | undefined;
  const observer = new MutationObserver(refresh);

  function refresh() {
    if (!address) return;
    const head = document.head;
    for (const link of originalLinks.keys()) {
      if (head.contains(link)) continue;
      restore(link);
      originalLinks.delete(link);
    }
    for (const link of head.querySelectorAll<HTMLLinkElement>(iconSelector)) {
      if (link === replacement) continue;
      originalLinks.set(link, link.rel);
      const otherRels = [...link.relList].filter(
        (rel) => rel.toLowerCase() !== "icon",
      );
      link.rel = otherRels.join(" ");
    }
    if (replacement.rel !== "icon") replacement.rel = "icon";
    if (replacement.href !== address) replacement.href = address;
    if (replacement.parentNode !== head) head.append(replacement);
  }

  function restore(link: HTMLLinkElement) {
    const original = originalLinks.get(link);
    if (original !== undefined && !link.relList.contains("icon"))
      link.rel = original;
  }

  return (next: string | undefined) => {
    address = next;
    if (next) {
      observer.observe(document.head, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["rel", "href"],
      });
      refresh();
      return;
    }
    observer.disconnect();
    replacement.remove();
    for (const link of originalLinks.keys()) restore(link);
    originalLinks.clear();
  };
}
