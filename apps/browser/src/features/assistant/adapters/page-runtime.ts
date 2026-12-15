// This function is serialized by Chrome and runs in the isolated world.
export async function runPage(
  expectedUrl: string,
  runId: string,
  operation: string,
  args: {
    ref?: string;
    query?: string;
    category?: string;
    offset?: number;
    scriptIndex?: number;
    amount?: number;
    value?: string;
  },
) {
  if (location.href !== expectedUrl)
    return { error: "Page changed. Start a new turn." };
  type State = {
    run: string;
    sequence: number;
    elements: Map<string, WeakRef<Element>>;
    refs: WeakMap<Element, string>;
    outline?: HTMLElement;
  };
  const key = Symbol.for("browser-mods.assistant.page");
  let state = Reflect.get(globalThis, key) as State | undefined;
  if (state?.run !== runId) {
    state?.outline?.remove();
    state = {
      run: runId,
      sequence: 0,
      elements: new Map(),
      refs: new WeakMap(),
    };
    Reflect.set(globalThis, key, state);
  }
  const session = state;
  const visible = (element: Element) =>
    !!element.getClientRects().length &&
    !element.closest("[hidden],[inert],[aria-hidden='true']") &&
    getComputedStyle(element).visibility === "visible";
  const tidy = (value: string | null | undefined, max = 240) =>
    (value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  const controlLabel = (element: Element) =>
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement ||
    element instanceof HTMLButtonElement
      ? Array.from(element.labels ?? [], (label) => label.textContent).join(" ")
      : "";
  const label = (node: Element) =>
    tidy(
      node.getAttribute("aria-label") ||
        controlLabel(node) ||
        node.getAttribute("alt") ||
        node.getAttribute("title") ||
        (node instanceof HTMLElement ? node.innerText : ""),
    );
  function reference(element: Element) {
    let ref = session.refs.get(element);
    if (!ref) {
      ref = `${runId}-${++session.sequence}`;
      session.refs.set(element, ref);
      session.elements.set(ref, new WeakRef(element));
      if (session.elements.size > 1600) {
        const first = session.elements.keys().next().value;
        if (first !== undefined) {
          const stale = session.elements.get(first)?.deref();
          if (stale) session.refs.delete(stale);
          session.elements.delete(first);
        }
      }
    }
    return ref;
  }
  function sanitizedAddress(value: string) {
    const url = URL.parse(value);
    if (
      !url ||
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return;
    url.search = "";
    url.hash = "";
    return url.href;
  }
  function describe(node: Element) {
    const rect = node.getBoundingClientRect();
    return {
      ref: reference(node),
      label: label(node),
      tag: node.tagName.toLowerCase(),
      role: node.getAttribute("role"),
      bounds: [rect.x, rect.y, rect.width, rect.height].map(Math.round),
      ...(node instanceof HTMLAnchorElement
        ? { url: sanitizedAddress(node.href) }
        : {}),
      ...(node instanceof HTMLImageElement
        ? { width: node.naturalWidth, height: node.naturalHeight }
        : {}),
      ...(node instanceof HTMLDetailsElement ? { expanded: node.open } : {}),
    };
  }
  function readableText(query: string | undefined, offset: number) {
    const root = document.body;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const pieces: string[] = [];
    let scanned = 0,
      skipped = 0,
      size = 0;
    let node: Node | null;
    const term = query?.toLowerCase();
    while ((node = walker.nextNode()) && scanned++ < 30000) {
      const element = node.parentElement;
      if (
        !element ||
        element.closest(
          "script, style, noscript, template, textarea, input, select, [contenteditable]",
        ) ||
        !visible(element)
      )
        continue;
      const value = tidy(node.textContent, 8000);
      if (!value || (term && !value.toLowerCase().includes(term))) continue;
      if (skipped++ < offset) continue;
      pieces.push(value);
      size += value.length;
      if (size >= 6000) break;
    }
    return {
      text: pieces.join("\n"),
      next: node ? skipped : null,
      limited: scanned >= 30000,
    };
  }

  const excluded =
    "script,style,template,noscript,input,textarea,select,iframe,[contenteditable]";
  function inspectable(node: Element) {
    return !node.closest(excluded);
  }
  function markup(root: Element) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
      acceptNode(node) {
        return node instanceof Element && inspectable(node)
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT;
      },
    });
    const nodes: Element[] = [root];
    let next: Node | null;
    while (nodes.length < 40 && (next = walker.nextNode()) instanceof Element)
      nodes.push(next);
    const escape = (value: string) =>
      value
        .replaceAll("&", "&amp;")
        .replaceAll('"', "&quot;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
    return {
      kind: "Live DOM element preview",
      ref: reference(root),
      elements: nodes.map((node) => ({
        ref: reference(node),
        parent:
          node === root || !node.parentElement
            ? null
            : reference(node.parentElement),
        openingTag:
          "<" +
          node.localName +
          [
            "id",
            "class",
            "role",
            "aria-hidden",
            "hidden",
            "type",
            "lang",
            "dir",
          ]
            .flatMap((name) => {
              const value = node.getAttribute(name);
              return value === null
                ? []
                : [" " + name + '="' + escape(value.slice(0, 120)) + '"'];
            })
            .join("") +
          ">",
      })),
      limited: nodes.length === 40,
    };
  }
  if (operation === "dom") {
    let root: Element | null | undefined;
    if (args.ref) root = session.elements.get(args.ref)?.deref();
    else if (args.query) {
      // No attribute predicates or pseudo-classes over sensitive DOM values.
      if (!/^[a-zA-Z0-9_ .#>+~,*-]+$/.test(args.query))
        return { error: "Use tag, ID, class, or combinator selectors." };
      try {
        root = document.querySelector(args.query);
      } catch {
        return { error: "Invalid selector." };
      }
    } else root = document.documentElement;
    if (!root?.isConnected || !inspectable(root))
      return { error: "No inspectable element matches." };
    return markup(root);
  }
  function isInlineJavaScript(script: HTMLScriptElement) {
    const type = script.type.trim().toLowerCase().split(";", 1)[0];
    return (
      !script.hasAttribute("src") &&
      [
        "",
        "module",
        "text/javascript",
        "application/javascript",
        "text/ecmascript",
        "application/ecmascript",
        "text/jscript",
      ].includes(type ?? "")
    );
  }
  function scriptMetadata(script: HTMLScriptElement, index: number) {
    return {
      index,
      kind: script.hasAttribute("src") ? "external" : "inline",
      sourceRef: isInlineJavaScript(script) ? reference(script) : null,
      url: script.src ? sanitizedAddress(script.src)?.slice(0, 300) : undefined,
      type: tidy(script.type, 80) || "classic",
      async: script.async,
      defer: script.defer,
      section: document.head.contains(script) ? "head" : "body",
    };
  }
  function excerpt(source: string, start: number, end: number) {
    // Use context on both sides so common credential literals can be masked
    // even when an excerpt starts or ends inside the literal.
    const contextStart = Math.max(0, start - 512);
    const mask = (value: string) => "•".repeat(value.length);
    return source
      .slice(contextStart, end + 512)
      .replace(
        /\b(?:sk-(?:proj-)?[\w-]{16,}|gh[pousr]_[\w]{20,}|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+|Bearer[ \t]+[\w.+/=-]{8,})/gi,
        mask,
      )
      .replace(
        /(["']?(?:api[_-]?key|(?:access|refresh|auth)[_-]?token|password|client[_-]?secret|authorization)["']?\s*[:=]\s*["'])([^"'\r\n]+)/gi,
        (_match: string, prefix: string, secret: string) =>
          prefix + mask(secret),
      )
      .slice(start - contextStart, end - contextStart);
  }
  if (operation === "scripts") {
    const offset = args.offset ?? 0;
    const end = Math.min(document.scripts.length, offset + 24);
    const items = [];
    for (let index = offset; index < end; index++) {
      const script = document.scripts[index];
      if (script) items.push(scriptMetadata(script, index));
    }
    return { items, next: end < document.scripts.length ? end : null };
  }
  if (operation === "inline_search") {
    const query = args.query;
    if (!query) return { error: "Enter literal JavaScript to search for." };
    const scripts = document.scripts;
    const start = args.scriptIndex ?? 0;
    let index = start;
    let offset = args.offset ?? 0;
    let remaining = 256_000;
    const hits = [];
    const stopAt = Math.min(scripts.length, start + 32);
    while (index < stopAt && remaining > 0 && hits.length < 8) {
      const script = scripts[index];
      const source = script && isInlineJavaScript(script) ? script.text : "";
      const end = Math.min(source.length, offset + remaining);
      while (offset < end && hits.length < 8 && script) {
        const match = source
          .slice(offset, end + query.length - 1)
          .indexOf(query);
        const matchStart = offset + match;
        if (match < 0 || matchStart >= end) {
          remaining -= end - offset;
          offset = end;
          break;
        }
        const from = Math.max(0, matchStart - 100);
        hits.push({
          ...scriptMetadata(script, index),
          matchStart,
          totalCharacters: source.length,
          excerptStart: from,
          excerpt: excerpt(
            source,
            from,
            Math.min(source.length, matchStart + query.length + 140),
          ),
        });
        remaining -= match + query.length;
        offset = matchStart + query.length;
      }
      if (offset >= source.length) {
        index++;
        offset = 0;
      }
    }
    return {
      scope: "Inline JavaScript in the current document",
      hits,
      next: index < scripts.length ? { scriptIndex: index, offset } : null,
    };
  }
  if (operation === "inline_capture" || operation === "inline_source") {
    const script = session.elements.get(args.ref ?? "")?.deref();
    if (
      !(script instanceof HTMLScriptElement) ||
      !script.isConnected ||
      script.ownerDocument !== document ||
      !isInlineJavaScript(script)
    )
      return {
        error:
          "Find an available inline JavaScript reference with page_find_inline_scripts or page_scripts.",
      };
    const source = script.text;
    if (operation === "inline_capture") {
      if (!source || source.length > 262144)
        return {
          error: "This script is empty or too large to save as a rule.",
        };
      return { source };
    }
    const start = Math.min(args.offset ?? 0, source.length);
    const end = Math.min(start + 1800, source.length);
    const hash =
      isSecureContext && source.length <= 262_144
        ? await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(source),
          )
        : undefined;
    return {
      start,
      source: excerpt(source, start, end),
      totalCharacters: source.length,
      sha256: hash
        ? [...new Uint8Array(hash)]
            .map((byte) => byte.toString(16).padStart(2, "0"))
            .join("")
        : null,
      next: end < source.length ? end : null,
    };
  }
  if (operation === "document") {
    return {
      title: tidy(document.title),
      origin: location.origin,
      readyState: document.readyState,
      language: tidy(document.documentElement.lang, 40),
      viewport: {
        width: innerWidth,
        height: innerHeight,
        pixelRatio: devicePixelRatio,
      },
      scriptElements: document.scripts.length,
      styleSheets:
        document.styleSheets.length + document.adoptedStyleSheets.length,
    };
  }
  if (operation === "stylesheets") {
    const offset = args.offset ?? 0;
    const sheets = document.styleSheets;
    const adopted = document.adoptedStyleSheets;
    const total = sheets.length + adopted.length;
    const end = Math.min(total, offset + 24);
    const items = [];
    for (let index = offset; index < end; index++) {
      const sheet =
        index < sheets.length ? sheets[index] : adopted[index - sheets.length];
      if (sheet)
        items.push({
          kind: sheet.href
            ? "external"
            : sheet.ownerNode
              ? "inline"
              : "adopted",
          url: sheet.href
            ? sanitizedAddress(sheet.href)?.slice(0, 300)
            : undefined,
          media: tidy(sheet.media.mediaText, 160),
          disabled: sheet.disabled,
        });
    }
    return { items, next: end < total ? end : null };
  }
  if (operation === "resources") {
    const resources = performance.getEntriesByType("resource");
    const offset = args.offset ?? 0;
    const items = resources.slice(offset, offset + 24).flatMap((entry) => {
      if (!(entry instanceof PerformanceResourceTiming)) return [];
      const url = sanitizedAddress(entry.name);
      return url
        ? [
            {
              url: url.slice(0, 300),
              initiator: entry.initiatorType,
              startMs: Math.round(entry.startTime),
              durationMs: Math.round(entry.duration),
              transferBytes: entry.transferSize,
              status: entry.responseStatus || null,
            },
          ]
        : [];
    });
    const [navigation] = performance.getEntriesByType("navigation");
    return {
      items,
      next: offset + 24 < resources.length ? offset + 24 : null,
      document:
        navigation instanceof PerformanceNavigationTiming
          ? {
              domReadyMs: Math.round(navigation.domContentLoadedEventEnd),
              loadMs: Math.round(navigation.loadEventEnd),
            }
          : null,
    };
  }
  if (operation === "styles") {
    const node = session.elements.get(args.ref ?? "")?.deref();
    if (!node?.isConnected || !inspectable(node))
      return {
        error: "Find an inspectable element with page_dom or page_elements.",
      };
    const styles = getComputedStyle(node);
    const bounds = node.getBoundingClientRect();
    return {
      tag: node.localName,
      bounds: [bounds.x, bounds.y, bounds.width, bounds.height].map(Math.round),
      computed: Object.fromEntries(
        [
          "display",
          "visibility",
          "opacity",
          "position",
          "z-index",
          "overflow",
          "width",
          "height",
          "box-sizing",
          "margin",
          "padding",
          "border-width",
          "grid-template-columns",
          "flex-direction",
          "align-items",
          "gap",
          "color",
          "background-color",
          "font-size",
          "font-weight",
          "line-height",
        ].map((name) => [name, styles.getPropertyValue(name).slice(0, 180)]),
      ),
    };
  }

  switch (operation) {
    case "identity":
      return { title: tidy(document.title), origin: location.origin };
    case "selection": {
      const selected = getSelection();
      if (
        selected?.anchorNode?.parentElement?.closest(
          "textarea,input,[contenteditable]",
        )
      )
        return { text: "" };
      return { text: tidy(selected?.toString(), 6000) };
    }
    case "text":
      return readableText(args.query, args.offset ?? 0);
    case "list": {
      const selectors: Record<string, string> = {
        headings: "h1,h2,h3,h4,h5,h6,[role=heading]",
        links: "a[href]",
        images: "img",
        buttons: "button,[role=button],summary,input[type=submit]",
        fields: "input:not([type=hidden]):not([type=password]),textarea,select",
        tables: "table",
        options: "select",
      };
      const filter = args.category === "sections" ? args.value : undefined;
      const selector = filter ? "[id]" : selectors[args.category ?? ""];
      if (!selector) return { error: "Unknown element category." };
      const elements = document.querySelectorAll(selector);
      const offset = args.offset ?? 0;
      const end = Math.min(elements.length, offset + 40);
      const items = [];
      for (let i = offset; i < end; i++) {
        const node = elements[i];
        if (
          node &&
          (!filter || node.matches(filter)) &&
          visible(node) &&
          (!args.query ||
            label(node).toLowerCase().includes(args.query.toLowerCase()))
        )
          items.push(describe(node));
      }
      return { items, next: end < elements.length ? end : null };
    }
    case "scroll":
      scrollBy({ top: args.amount ?? 0, behavior: "instant" });
      return { position: scrollY };
    case "clear":
      session.outline?.remove();
      return { cleared: true };
    case "media": {
      const element = Array.from(document.querySelectorAll("video,audio")).find(
        (item) => item instanceof HTMLMediaElement && visible(item),
      );
      if (!(element instanceof HTMLMediaElement))
        return { error: "No visible media player." };
      return {
        ...describe(element),
        speed: element.playbackRate,
        paused: element.paused,
        seconds: element.currentTime,
      };
    }
  }

  const element = session.elements.get(args.ref ?? "")?.deref();
  if (!element?.isConnected || !visible(element))
    return { error: "Element changed or is unavailable. Find it again." };
  if (operation === "inspect") return describe(element);
  if (operation === "cosmetic_target") {
    const id = element.id;
    const tag = element.localName;
    if (
      !(element instanceof HTMLElement) ||
      !/^[a-zA-Z_][\w-]{0,79}$/.test(id) ||
      document.querySelectorAll(`#${id}`).length !== 1 ||
      (args.value && !element.matches(args.value))
    )
      return {
        error: "Choose an ordinary visible section with a unique HTML ID.",
      };
    return { id, tag, label: label(element) };
  }
  if (operation === "table" && element instanceof HTMLTableElement) {
    const offset = args.offset ?? 0;
    const rows = Array.from(element.rows).slice(offset, offset + 24);
    return {
      rows: rows.map((row) =>
        Array.from(row.cells)
          .slice(0, 18)
          .map((cell) => tidy(cell.innerText, 200)),
      ),
      next:
        offset + rows.length < element.rows.length
          ? offset + rows.length
          : null,
    };
  }
  if (operation === "highlight") {
    session.outline?.remove();
    element.scrollIntoView({
      block: "center",
      inline: "nearest",
      behavior: "instant",
    });
    const rect = element.getBoundingClientRect();
    const outline = document.createElement("div");
    outline.setAttribute("aria-hidden", "true");
    outline.style.cssText =
      "position:absolute;pointer-events:none;z-index:2147483647;outline:3px solid #58a6ff;border-radius:4px";
    Object.assign(outline.style, {
      left: `${rect.left + scrollX}px`,
      top: `${rect.top + scrollY}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
    document.body.append(outline);
    session.outline = outline;
    setTimeout(() => {
      outline.remove();
    }, 8000);
    return { highlighted: true };
  }
  if (
    operation === "disclosure" &&
    element instanceof HTMLElement &&
    element.tagName === "SUMMARY" &&
    element.parentElement instanceof HTMLDetailsElement
  ) {
    element.parentElement.open = args.value === "open";
    return { expanded: element.parentElement.open };
  }
  if (operation === "activate" && element instanceof HTMLAnchorElement) {
    const url = sanitizedAddress(element.href);
    // Return a normal link for Chrome navigation. Keep query strings and
    // fragments inside the browser and exclude executable schemes.
    if (url) return { link: element.href, label: label(element) };
  }
  if (
    operation === "field" &&
    (element instanceof HTMLTextAreaElement ||
      element instanceof HTMLInputElement)
  ) {
    const type =
      element instanceof HTMLInputElement ? element.type : "textarea";
    const identity = [
      element.name,
      element.id,
      element.autocomplete,
      label(element),
    ].join(" ");
    if (
      !["text", "search", "textarea"].includes(type) ||
      /password|token|secret|credit|card|otp|code|login|account|auth|credential|pay/i.test(
        identity,
      ) ||
      element.disabled ||
      element.readOnly
    )
      return { error: "This field requires manual entry." };
    const prototype =
      element instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      element,
      args.value ?? "",
    );
    element.dispatchEvent(
      new InputEvent("input", { bubbles: true, composed: true }),
    );
    return { filled: true };
  }
  if (operation === "options" && element instanceof HTMLSelectElement)
    return {
      options: Array.from(element.options)
        .slice(0, 60)
        .map((option) => ({
          label: tidy(option.label),
          disabled: option.disabled,
        })),
    };
  if (
    operation === "select" &&
    element instanceof HTMLSelectElement &&
    !element.disabled
  ) {
    const matches = Array.from(element.options).filter(
      (option) =>
        tidy(option.label) === args.value &&
        !option.disabled &&
        !option.closest("optgroup[disabled]"),
    );
    if (matches.length !== 1 || !matches[0])
      return { error: "Choose a unique enabled option label." };
    element.selectedIndex = matches[0].index;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return { selected: tidy(matches[0].label) };
  }
  if (operation === "search_preview" || operation === "search_submit") {
    if (
      !(
        element instanceof HTMLButtonElement ||
        element instanceof HTMLInputElement
      ) ||
      element.type !== "submit" ||
      element.disabled ||
      !element.form
    )
      return { error: "Choose a visible search submit button." };
    const form = element.form;
    const controls = Array.from(form.elements);
    const method = element.getAttribute("formmethod") || form.method;
    const destination = URL.parse(
      element.hasAttribute("formaction") ? element.formAction : form.action,
    );
    if (
      method.toLowerCase() !== "get" ||
      destination?.origin !== location.origin ||
      (element.getAttribute("formtarget") || form.target || "_self") !==
        "_self" ||
      controls.some(
        (control) =>
          control instanceof HTMLInputElement &&
          (!["search", "text", "submit", "button", "reset"].includes(
            control.type,
          ) ||
            /password|token|secret|credit|otp|login|credential|auth/i.test(
              control.name,
            )),
      ) ||
      !controls.some(
        (control) =>
          control instanceof HTMLInputElement &&
          (control.type === "search" ||
            control.name === "q" ||
            control.name === "search"),
      )
    )
      return { error: "This form requires manual submission." };
    const address = new URL(destination.href);
    address.search = new URLSearchParams(
      Array.from(new FormData(form, element), ([name, value]) => [
        name,
        typeof value === "string" ? value : "",
      ]),
    ).toString();
    const target = address.href;
    if (operation === "search_preview") return { searchTarget: target };
    if (target !== args.value)
      return { error: "The search changed during review." };
    form.requestSubmit(element);
    return { submitted: true };
  }
  if (
    operation === "click" &&
    element instanceof HTMLButtonElement &&
    !element.disabled &&
    element.type === "button"
  ) {
    element.click();
    return { clicked: true };
  }
  if (element instanceof HTMLMediaElement) {
    if (operation === "media_speed" && args.amount !== undefined)
      element.playbackRate = args.amount;
    else if (operation === "media_seek" && args.amount !== undefined)
      element.currentTime = Math.max(0, args.amount);
    else if (operation === "media_pause") element.pause();
    else if (operation === "media_play")
      return element.play().then(
        () => ({ paused: false }),
        () => ({ error: "Use the page’s play button to resume this player." }),
      );
    else return { error: "Unsupported media action." };
    return {
      speed: element.playbackRate,
      seconds: element.currentTime,
      paused: element.paused,
    };
  }
  return { error: "This action is unavailable for this element." };
}
