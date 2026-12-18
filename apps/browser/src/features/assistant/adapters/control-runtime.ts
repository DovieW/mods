export type ControlAction =
  | "fill"
  | "select"
  | "submit"
  | "click"
  | "hover"
  | "scroll_into_view"
  | "wait_visible"
  | "check"
  | "uncheck";
type Fingerprint = { key: string; semantic: string };
export type ControlPlan = Fingerprint & {
  ref: string;
  action: ControlAction;
  label: string;
  site: string;
  intent: "search" | "filter" | "navigate" | "draft" | "external" | "inspect";
  review: boolean;
  version: string;
  summary: string;
};
export type ControlRequest = {
  stage: "plan" | "apply" | "bind" | "mark" | "verify";
  action: ControlAction;
  ref?: string;
  value?: string;
  version?: string;
  fingerprint?: Fingerprint;
  marker?: string;
  point?: { x: number; y: number };
};

// Serialized in the extension's isolated world, in the document which issued
// the element ref. No selectors, JS or form destinations come from the model.
export async function runControl(
  url: string,
  runId: string,
  request: ControlRequest,
): Promise<
  | { ok: true; plan: ControlPlan; effect?: Record<string, unknown> }
  | { ok: false; error: string }
> {
  const fail = (error: string) => ({ ok: false as const, error });
  const manual = () =>
    fail(
      "Leave sign-in, security prompts and sensitive fields to the user in Chrome.",
    );
  const state = Reflect.get(
    globalThis,
    Symbol.for("browser-mods.assistant.page"),
  ) as
    | {
        run: string;
        prefix: string;
        sequence: number;
        elements: Map<string, WeakRef<Element>>;
        refs: WeakMap<Element, string>;
      }
    | undefined;
  const { action, stage, value = "", marker } = request;
  const attribute = "data-browser-mods-playwright";
  if (location.href !== url || !state || state.run !== runId)
    return fail("The document changed. Inspect the page again.");
  if (!isSecureContext)
    return fail(
      "Browser controls require a secure page. Complete this step manually.",
    );
  const hash = async (data: string) =>
    Array.from(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data)),
      ),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
  const visible = (el: Element) =>
    el.isConnected &&
    !el.matches(":disabled,[aria-disabled=true]") &&
    !el.closest("[hidden],[inert],[aria-hidden=true],[aria-disabled=true]") &&
    el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility === "visible";
  const tidy = (s: string | null | undefined, n = 120) =>
    (s ?? "")
      .replace(/[\s\u200b\u202a-\u202e\u2066-\u2069]+/g, " ")
      .trim()
      .slice(0, n);
  const label = (el: HTMLElement) => {
    const control =
      el instanceof HTMLSelectElement ||
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement;
    const labels = control
      ? Array.from(el.labels ?? [], (l) => l.textContent).join(" ")
      : "";
    return tidy(
      el.getAttribute("aria-label") ||
        labels ||
        el.title ||
        (el instanceof HTMLInputElement && el.type === "submit"
          ? el.value
          : "") ||
        (control ? el.getAttribute("placeholder") || el.name : el.innerText),
    );
  };
  const formOf = (el: HTMLElement) =>
    el instanceof HTMLButtonElement ||
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
      ? el.form
      : el.closest("form");
  const filtering = action === "check" || action === "uncheck";
  const selector = filtering
    ? "input[type=checkbox],input[type=radio]"
    : action === "fill"
      ? "input[type=search],input[type=text],input:not([type]),textarea"
      : action === "select"
        ? "select"
        : action === "submit"
          ? "button,input[type=submit],input[type=search],input[type=text],input:not([type])"
          : action === "click"
            ? "button,[role=button],summary,input[type=button],input[type=submit]"
            : "button,[role=button],summary,input:not([type=hidden]),textarea,select,a[href],h1,h2,h3,table,[role=heading]";
  function descriptor(el: HTMLElement, semantic: boolean) {
    const form = formOf(el);
    const path = form
      ? URL.parse(
          form.getAttribute("action") || location.pathname,
          location.href,
        )?.pathname
      : "";
    return JSON.stringify([
      location.origin,
      action,
      el.localName,
      el.getAttribute("type") || "",
      el.getAttribute("role") || "",
      label(el),
      form?.getAttribute("role") || "",
      path,
      semantic ? "" : el.getAttribute("name") || el.id,
    ]);
  }
  let ref = request.ref;
  let el = ref ? state.elements.get(ref)?.deref() : undefined;
  if (stage === "bind" && request.fingerprint) {
    const fingerprint = request.fingerprint;
    const candidates = Array.from(document.querySelectorAll(selector)).filter(
      (candidate): candidate is HTMLElement =>
        candidate instanceof HTMLElement && visible(candidate),
    );
    if (candidates.length > 300)
      return fail(
        "Too many controls. Inspect the page and choose a fresh reference.",
      );
    const matches = await Promise.all(
      candidates.map(async (node) => ({
        node,
        exact: (await hash(descriptor(node, false))) === fingerprint.key,
        semantic:
          !!label(node) &&
          (await hash(descriptor(node, true))) === fingerprint.semantic,
      })),
    );
    const exact = matches.filter((m) => m.exact);
    const set = exact.length ? exact : matches.filter((m) => m.semantic);
    if (set.length !== 1 || !set[0])
      return fail(
        "No unique visible match. Inspect the controls again to repair these steps.",
      );
    el = set[0].node;
    ref = state.refs.get(el);
    if (!ref) {
      if (state.elements.size >= 1600)
        return fail("Element limit reached. Start a new turn.");
      ref = state.prefix + "-" + String(++state.sequence);
      state.refs.set(el, ref);
      state.elements.set(ref, new WeakRef(el));
    }
  }
  if (!ref || !(el instanceof HTMLElement) || !visible(el))
    return fail("The target changed or is unavailable. Find it again.");
  const node = el;
  const form = formOf(node);
  const button =
    node instanceof HTMLButtonElement || node instanceof HTMLInputElement;
  const implicit =
    action === "submit" &&
    node instanceof HTMLInputElement &&
    ["text", "search"].includes(node.type) &&
    form !== null;
  const submit =
    button && (node.type === "submit" || implicit) && form !== null;
  if (action === "submit" && !submit)
    return fail("Choose a visible form submit button.");
  const security =
    /(?:pass(?:word|key|code)|security.?(?:key|code|question)|api.?key|secret|token|one.?time|two.?factor|authenticat|credential|log.?in|sign.?in|sign.?up|verif(?:y|ication)|credit.?card|card.?number|card.?expiry|payment.?method|routing.?number|captcha|webauthn|(?:^|[^a-z])(?:otp|pin|2fa|mfa|fido2?|cvv|cvc|ssn)(?:$|[^a-z]))/i;
  const protectedInput =
    "input:is([type=password],[autocomplete~=one-time-code],[autocomplete~=current-password],[autocomplete~=new-password],[autocomplete^=cc-],[autocomplete~=webauthn])";
  const sensitive = (item: HTMLElement) =>
    security.test(
      [
        item.getAttribute("autocomplete"),
        item.id,
        item.getAttribute("name"),
        item.getAttribute("placeholder"),
        label(item),
      ].join(" "),
    );
  const controls = form
    ? Array.from(form.elements).filter(
        (
          field,
        ): field is
          | HTMLInputElement
          | HTMLSelectElement
          | HTMLTextAreaElement
          | HTMLButtonElement =>
          field instanceof HTMLInputElement ||
          field instanceof HTMLSelectElement ||
          field instanceof HTMLTextAreaElement ||
          field instanceof HTMLButtonElement,
      )
    : [];
  if (implicit && controls.some((el) => el.type === "submit" && visible(el)))
    return fail(
      "Choose the visible submit button so its action can be checked.",
    );
  if (controls.length > 120)
    return fail("This form is too large to review. Complete it manually.");
  const destination = URL.parse(
    submit && node.hasAttribute("formaction")
      ? node.formAction
      : form?.action || location.href,
    location.href,
  );
  const method =
    submit && (node.getAttribute("formmethod") || form.method).toLowerCase();
  const zone = node.closest('form,dialog,[role="dialog"],[role="alertdialog"]');
  if (
    security.test(location.pathname) ||
    sensitive(node) ||
    node.matches(protectedInput) ||
    zone?.querySelector(protectedInput) ||
    (!zone &&
      action === "click" &&
      Array.from(document.querySelectorAll(protectedInput)).some(
        (field) =>
          visible(field) && !field.closest("form,dialog,[role=dialog]"),
      )) ||
    security.test(
      [form?.id, form?.getAttribute("aria-label"), destination?.pathname].join(
        " ",
      ),
    ) ||
    controls.some(
      (field) =>
        field.type !== "hidden" &&
        (sensitive(field) ||
          field.matches(protectedInput) ||
          field.type === "file"),
    )
  )
    return manual();
  if (!node.matches(selector))
    return fail("This control does not support the requested action.");
  if ((action === "click" || submit) && node.closest("a[href]"))
    return fail("Use page_open_link to inspect the destination.");
  if (
    submit &&
    (!destination ||
      destination.origin !== location.origin ||
      destination.username ||
      destination.password ||
      !["get", "post"].includes(method || "") ||
      (
        node.getAttribute("formtarget") ||
        form.target ||
        document.querySelector("base[target]")?.getAttribute("target") ||
        "_self"
      ).toLowerCase() !== "_self")
  )
    return fail(
      "This form opens a different site or context. Complete it manually.",
    );
  if (
    action === "fill" &&
    (!(
      node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement
    ) ||
      node.readOnly)
  )
    return fail("This field requires manual entry.");
  const options = () =>
    node instanceof HTMLSelectElement
      ? Array.from(node.options).filter(
          (option) =>
            tidy(option.label, 240) === value &&
            !option.disabled &&
            !option.closest("optgroup[disabled]"),
        )
      : [];
  if (action === "select" && stage !== "bind" && options().length !== 1)
    return fail("Choose one unique enabled option label.");
  const external =
    /(?:^|[^a-z])(?:order|purchase|buy|basket|cart|checkout|pay|transfer|confirm|sell|subscribe|unsubscribe|invite|send|share|publish|post|reply|save|create|add|upload|accept|agree|allow|grant|decline|delete|clear|update|remove|cancel|book|reserve|follow|like|apply now|connect|register|join|commit|save changes|sign out|log out)(?:\b|$)/i;
  const text = label(node);
  const identity = [text, node.getAttribute("name"), node.id].join(" ");
  const fields = controls.filter(
    (field) => !["button", "submit", "hidden", "reset"].includes(field.type),
  );
  const safeFields = fields.every((field) =>
    [
      "search",
      "text",
      "number",
      "radio",
      "checkbox",
      "select-one",
      "range",
      "date",
    ].includes(field.type),
  );
  const searchField = (field: HTMLElement) =>
    field instanceof HTMLInputElement &&
    (field.type === "search" ||
      /^(?:q|s|query|search|keyword|keywords)$/i.test(field.name) ||
      field.getAttribute("role") === "searchbox");
  const intentText = [
    identity,
    node.getAttribute("data-action"),
    node.getAttribute("onclick")?.slice(0, 500),
    form?.id,
    form?.getAttribute("role"),
    form?.getAttribute("aria-label"),
    form ? destination?.pathname : "",
  ].join(" ");
  const isSearch =
    searchField(node) ||
    fields.some(searchField) ||
    /\b(?:search|find|lookup)\b/i.test(intentText);
  const isFilter =
    /\b(?:filters?|sort(?:ing)?|refine|show results|apply filters?|price range|search results)\b/i.test(
      intentText,
    );
  const hasRisk =
    external.test(
      intentText.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " "),
    ) ||
    (submit &&
      destination &&
      Array.from(destination.searchParams).some(([name, val]) =>
        external.test(name + " " + val),
      )) ||
    (submit && external.test(form.getAttribute("onsubmit") ?? "")) ||
    controls.some(
      (c) =>
        c.type === "hidden" &&
        external.test(c.name + " " + c.value.slice(0, 80)),
    ) ||
    (submit && !safeFields);
  const ordinarySubmit =
    !submit ||
    ((method === "get" || method === "post") &&
      fields.length > 0 &&
      safeFields &&
      (implicit ||
        /^(?:search|find|filter|apply(?: filters?)?|go|lookup|show(?: results)?|refine|sort|view results)$/i.test(
          text,
        ) ||
        (!text &&
          (form.getAttribute("role") === "search" ||
            fields.some(searchField)))));
  const harmlessClick =
    action === "click" &&
    !submit &&
    !hasRisk &&
    /^(?:show more|show less|expand|collapse|next page|previous page|open filters|filters?|sort|more results|search|find|apply filters)$/i.test(
      text,
    );
  const inspect = ["wait_visible", "hover", "scroll_into_view"].includes(
    action,
  );
  const intent: ControlPlan["intent"] = inspect
    ? "inspect"
    : !hasRisk &&
        ordinarySubmit &&
        (action !== "click" || submit || harmlessClick) &&
        (isSearch || isFilter)
      ? isFilter
        ? "filter"
        : "search"
      : harmlessClick
        ? "navigate"
        : action === "fill" && !hasRisk
          ? "draft"
          : "external";
  if (implicit && intent !== "search" && intent !== "filter")
    return fail(
      "Use the visible submit button or complete this form manually.",
    );
  if (
    filtering &&
    (!(node instanceof HTMLInputElement) ||
      !["search", "filter"].includes(intent) ||
      (node.type === "radio" && action === "uncheck"))
  )
    return fail(
      "Choose an ordinary search filter. To change a radio group, select another option.",
    );
  const review = intent === "external";
  const snapshot = () =>
    JSON.stringify([
      location.href,
      action,
      node instanceof HTMLInputElement ? node.checked : null,
      descriptor(node, false),
      node.getAttribute("onclick"),
      node.getAttribute("value"),
      node.getAttribute("aria-label"),
      node.getAttribute("aria-pressed"),
      node.getAttribute("aria-expanded"),
      node.getAttribute("data-action"),
      node.getAttribute("formaction"),
      node.getAttribute("formtarget"),
      node.getAttribute("formmethod"),
      form?.action,
      form?.target,
      form?.method,
      form?.getAttribute("aria-label"),
      form?.id,
      controls.map((field) => [
        field.type,
        field.name,
        field.disabled,
        field.value,
        field instanceof HTMLInputElement ? field.checked : null,
        field instanceof HTMLSelectElement
          ? Array.from(field.selectedOptions, (o) => o.value)
          : null,
      ]),
      options().map((o) => [o.index, o.value]),
    ]);
  const original = snapshot();
  if (original.length > 150000)
    return fail("The form is too large to verify safely.");
  const [version, key, semantic] = await Promise.all([
    hash(original),
    hash(descriptor(node, false)),
    hash(descriptor(node, true)),
  ]);
  if (
    stage === "bind" &&
    request.fingerprint &&
    key !== request.fingerprint.key &&
    semantic !== request.fingerprint.semantic
  )
    return fail("The matched control changed.");
  if (
    !visible(node) ||
    url !== location.href ||
    original !== snapshot() ||
    (request.version && request.version !== version)
  )
    return fail("The control or form changed during review. Inspect it again.");
  const summary = submit
    ? fields
        .filter(
          (field) =>
            visible(field) &&
            !field.disabled &&
            (!(field instanceof HTMLInputElement) ||
              !["checkbox", "radio"].includes(field.type) ||
              field.checked),
        )
        .slice(0, 8)
        .map(
          (field) =>
            tidy(label(field) || field.name || field.type, 48) +
            " = " +
            tidy(field.value, 100),
        )
        .join(" · ")
    : "";
  const plan: ControlPlan = {
    action,
    ref,
    version,
    key,
    semantic,
    label: text || node.localName,
    site: location.hostname,
    intent,
    review,
    summary,
  };
  if (stage === "plan" || stage === "bind") return { ok: true, plan };
  if (stage === "mark" && marker && !node.hasAttribute(attribute)) {
    node.setAttribute(attribute, marker);
    setTimeout(() => {
      if (node.getAttribute(attribute) === marker)
        node.removeAttribute(attribute);
    }, 15000);
    return { ok: true, plan };
  }
  if (stage === "verify" && marker && node.getAttribute(attribute) === marker) {
    if (request.point) {
      const hit = document.elementFromPoint(request.point.x, request.point.y);
      if (
        !hit ||
        !(node === hit || node.contains(hit)) ||
        (hit !== node &&
          hit.closest("button,a,input,select,textarea,[role=button]") !== node)
      )
        return fail("A different element covers the control.");
    }
    return { ok: true, plan };
  }
  if (stage !== "apply" || !request.version)
    return fail("The action needs a fresh preview.");
  if (
    action === "fill" &&
    (node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement)
  ) {
    const prototype =
      node instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(node, value);
    node.dispatchEvent(
      new InputEvent("input", { bubbles: true, composed: true }),
    );
    if (!node.isConnected || node.value !== value)
      return fail(
        "The field changed after input. Inspect the result before retrying.",
      );
    return { ok: true, plan, effect: { filled: true } };
  }
  if (action === "select" && node instanceof HTMLSelectElement) {
    const [match] = options();
    if (!match) return fail("Option changed.");
    node.selectedIndex = match.index;
    node.dispatchEvent(new Event("input", { bubbles: true }));
    node.dispatchEvent(new Event("change", { bubbles: true }));
    if (!node.isConnected || !match.selected)
      return fail("The selection changed. Inspect the result before retrying.");
    return { ok: true, plan, effect: { selected: true } };
  }
  if (submit && (action === "submit" || action === "click")) {
    if (
      !form.noValidate &&
      !node.formNoValidate &&
      controls.some((field) => field.willValidate && !field.validity.valid)
    )
      return fail("Required fields are incomplete. No form was sent.");
    if (implicit) HTMLFormElement.prototype.requestSubmit.call(form);
    else HTMLFormElement.prototype.requestSubmit.call(form, node);
    return {
      ok: true,
      plan,
      effect: {
        submitted: true,
        verify: "Read the resulting page before claiming success.",
      },
    };
  }
  if (filtering && node instanceof HTMLInputElement) {
    const checked = action === "check";
    if (node.checked !== checked) node.click();
    if (!node.isConnected || node.checked !== checked)
      return fail(
        "The filter changed unexpectedly. Inspect the page before retrying.",
      );
    return { ok: true, plan, effect: { checked } };
  }
  if (action === "click") {
    node.click();
    return {
      ok: true,
      plan,
      effect: {
        clicked: true,
        verify: "Check the page result. Do not repeat an uncertain change.",
      },
    };
  }
  return fail("This action requires Desktop Mods.");
}
