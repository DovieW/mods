type Step = {
  code: string;
  delay: number;
  modifiers?: Record<string, boolean> | null;
};
type Snapshot = {
  tap: {
    code: string;
    macro?: { keys: Step[]; applyAlt?: boolean; endEnter?: boolean } | null;
  } | null;
  hold: unknown;
  doubleTap: unknown;
  tapHold: unknown;
};
type Key = {
  keyUrl: string;
  index: number;
  isModifiable: boolean;
  isPreceded: boolean;
  isPreceding: boolean;
  detached: boolean;
  clear(): void;
  toJSON(): Snapshot;
  $treenode: { applySnapshot(value: Snapshot): void };
};
type Store = {
  user: { logged: boolean; ackMacroRisks: boolean };
  revision?: { editable: boolean; compiling: boolean; currentCombo: unknown };
  layer?: {
    position: number;
    title: string;
    currentKey: Key | null;
    keys: Key[];
  };
};
type Container = {
  stateNode?: { current?: { child?: { memoizedProps?: { value?: Store } } } };
};

// Serialized by chrome.scripting. All page references and undo data stay on this tab.
export function openEditor(expected: string) {
  if (
    location.origin !== "https://configure.zsa.io" ||
    location.href !== expected
  )
    return false;
  const app = document.getElementById("app");
  const root =
    app && Object.keys(app).find((k) => k.startsWith("__reactContainer$"));
  if (!app || !root) return;
  const container = (app as unknown as Record<string, Container>)[root];
  const current = () =>
    container?.stateNode?.current?.child?.memoizedProps?.value;
  const store = current();
  if (!store?.user) return;
  const layer = store.layer,
    key = layer?.currentKey;
  if (!layer || !key) return false;
  const valid = () =>
    location.href === expected &&
    current() === store &&
    store.layer === layer &&
    store.revision?.editable &&
    !store.revision.compiling &&
    !store.revision.currentCombo &&
    layer.currentKey === key &&
    layer.keys[key.index] === key &&
    key.isModifiable &&
    !key.detached &&
    !key.isPreceded &&
    !key.isPreceding &&
    key.keyUrl === location.pathname.replace(/\/?$/, "/");
  if (!valid()) return false;
  if (
    typeof key.$treenode.applySnapshot !== "function" ||
    typeof key.clear !== "function" ||
    typeof key.toJSON !== "function"
  )
    return;
  const id = "browser-mods-oryx";
  if (document.getElementById(id)) return true;
  const original = key.toJSON();
  const macro = original.tap?.macro;
  const limit = () => (store.user.logged && store.user.ackMacroRisks ? 24 : 5);
  let fingerprint = JSON.stringify(original);
  const dialog = document.createElement("dialog");
  dialog.id = id;
  dialog.style.cssText =
    "position:fixed;inset:0;margin:auto;padding:0;border:1px solid #545c75;border-radius:16px;width:min(450px,94vw);max-height:94vh;overflow:auto;background:#171c29;color:#f6f7ff;color-scheme:dark";
  const panel = document.createElement("div");
  panel.style.padding = "24px";
  dialog.append(panel);
  const shadow = panel.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = `
 :host{display:block;font:15px/1.45 system-ui;text-align:left;color:#f6f7ff}
 h2{margin:0 0 4px;font-size:22px}p{color:#c3cbdf;margin:6px 0;overflow-wrap:anywhere}
 label{display:block;margin-top:16px;font-weight:550}
 input,textarea,select,button{font:inherit;color:inherit;border-radius:8px;padding:10px;border:1px solid #606b80;background:#101421;box-sizing:border-box}
 input,textarea,select{display:block;width:100%;margin-top:5px}textarea{resize:vertical;font:17px/1.5 monospace}
 button{cursor:pointer;background:#252d40}button:last-child{background:#a6d6ff;color:#102036;font-weight:600}
 button:disabled{opacity:.5;cursor:default}footer{display:flex;gap:10px;justify-content:flex-end;margin-top:18px}
 :focus-visible{outline:2px solid #93d0ff;outline-offset:2px}
 output{display:block;margin:14px 0;color:#a6d6ff}small{color:#ffc98e}`;
  shadow.append(style);
  function add<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    text = "",
    parent: ShadowRoot | HTMLElement = shadow,
  ) {
    const el = document.createElement(tag);
    el.textContent = text;
    parent.append(el);
    return el;
  }
  add("h2", "Edit Oryx macro").id = id + "-title";
  dialog.setAttribute("aria-label", "Edit Oryx macro");
  add(
    "p",
    (layer.title || "Layer " + String(layer.position)) +
      " · Key " +
      String(key.index) +
      " · " +
      (macro
        ? String(macro.keys.length) + " steps"
        : [
            original.tap?.code,
            original.hold && "hold",
            original.doubleTap && "double tap",
            original.tapHold && "tap and hold",
          ]
            .filter(Boolean)
            .join(" + ") || "Unassigned"),
  );
  const text = add(
    "textarea",
    "",
    add("label", macro ? "New text (leave blank to retime)" : "Text to type"),
  );
  text.rows = 2;
  text.spellcheck = false;
  text.autocomplete = "off";
  text.placeholder = "US keyboard · up to " + String(limit()) + " steps";
  const wait = add("input", "", add("label", "Between keystrokes (ms)"));
  wait.type = "number";
  wait.min = "0";
  wait.max = "5000";
  wait.required = true;
  wait.value = String(macro?.keys[0]?.delay ?? 100);
  const ending = add("select", "", add("label", "Append key"));
  add("option", "None", ending).value = "";
  add("option", "Enter", ending).value = "Enter";
  add("option", "Tab", ending).value = "Tab";
  const status = add("output");
  status.setAttribute("aria-live", "polite");
  add(
    "small",
    "Oryx autosaves macros and may publish them. Never enter secrets.",
  );
  const footer = add("footer");
  const close = add("button", "Cancel", footer),
    apply = add("button", "Apply to draft", footer);
  dialog.onclose = () => {
    dialog.remove();
  };
  close.onclick = () => {
    dialog.close();
  };
  for (const event of [
    "pointerdown",
    "mousedown",
    "mouseup",
    "click",
    "keydown",
    "keyup",
    "keypress",
    "paste",
  ])
    dialog.addEventListener(event, (e) => {
      e.stopPropagation();
    });
  const plain = "1234567890-=[]\\;',./" + String.fromCharCode(96);
  const shifted = '!@#$%^&*()_+{}|:"<>?~';
  const codes =
    "1 2 3 4 5 6 7 8 9 0 MINUS EQUAL LBRACKET RBRACKET BSLASH SCOLON QUOTE COMMA DOT SLASH GRAVE".split(
      " ",
    );
  function step(ch: string, delay: number): Step {
    const pos = shifted.indexOf(ch);
    const code = /^[A-Za-z]$/.test(ch)
      ? ch.toUpperCase()
      : ch === " "
        ? "SPACE"
        : ch === "\n"
          ? "ENTER"
          : ch === "\t"
            ? "TAB"
            : codes[pos < 0 ? plain.indexOf(ch) : pos];
    if (!code) throw Error("Use US keyboard characters, tabs or line breaks.");
    return {
      code: "KC_" + code,
      delay,
      modifiers: pos >= 0 || /[A-Z]/.test(ch) ? { leftShift: true } : null,
    };
  }
  let applied = false;
  function preview() {
    apply.disabled = true;
    const ms = wait.valueAsNumber;
    const str = text.value;
    const suffix =
      ending.value === "Enter" ? "\n" : ending.value === "Tab" ? "\t" : "";
    const length = str.length || macro?.keys.length || 0;
    const count = length + suffix.length;
    if (!length) {
      status.textContent =
        "Enter a sequence to replace the current assignment.";
      return;
    }
    if (!str && suffix && macro?.endEnter) {
      status.textContent =
        "This macro already sends Enter automatically. Enter new text to change the ending.";
      return;
    }
    if (count > limit()) {
      status.textContent =
        count > 24
          ? "Oryx allows 24 steps. Shorten the sequence."
          : "For more than five steps, sign in and acknowledge the long macro warning in Oryx.";
      return;
    }
    if (!wait.validity.valid || !Number.isInteger(ms)) {
      status.textContent = "Enter a whole number from 0 to 5000.";
      return;
    }
    if (!str && macro?.applyAlt) {
      status.textContent =
        "Oryx hides delays for Alt sequences. Enter new text to replace this macro.";
      return;
    }
    try {
      const next = structuredClone(original);
      if (str) {
        next.tap = {
          code: "KC_TRANSPARENT",
          macro: {
            keys: Array.from(str + suffix, (ch, i) =>
              step(ch, i === count - 1 ? 0 : ms),
            ),
          },
        };
        next.hold = next.doubleTap = next.tapHold = null;
        Object.assign(next, {
          customLabel: null,
          icon: null,
          emoji: null,
          tappingTerm: null,
          lockGlowColor: null,
        });
      } else {
        const keys = next.tap?.macro?.keys;
        if (keys && suffix) keys.push(step(suffix, keys.at(-1)?.delay ?? 0));
        keys?.forEach((k, i) => {
          if (i < count - 1) k.delay = ms;
        });
      }
      status.textContent =
        (suffix ? "Appends " + ending.value + " · " : "") +
        String(count) +
        " steps · " +
        String(count - 1) +
        " gaps · " +
        String((count - 1) * ms) +
        " ms between steps in total. " +
        (str
          ? "Replaces all actions and the label."
          : suffix
            ? "Retimes existing steps and preserves the final wait."
            : "Keeps actions and final wait.");
      apply.disabled = !str && count < 2;
      return next;
    } catch {
      status.textContent = "Use US keyboard characters, tabs or line breaks.";
      return;
    }
  }
  text.oninput = wait.oninput = ending.onchange = preview;
  apply.onclick = () => {
    const next = applied ? original : preview();
    if (!next) return;
    apply.disabled = true;
    try {
      if (!valid() || JSON.stringify(key.toJSON()) !== fingerprint) {
        status.textContent =
          "Selection or assignment changed. Close and reopen to continue.";
        return;
      }
      // Recreate steps so Oryx initializes their derived key data. Its patch listener debounces draft saves.
      const replace = !!text.value || !!ending.value;
      const write = (value: Snapshot) => {
        if (replace) key.clear();
        key.$treenode.applySnapshot(value);
      };
      const before = key.toJSON();
      try {
        write(next);
      } catch {
        write(before);
        throw Error();
      }
      fingerprint = JSON.stringify(key.toJSON());
      text.disabled = wait.disabled = ending.disabled = true;
      close.textContent = "Done";
      status.textContent = applied
        ? "Original assignment restored in Oryx."
        : "Draft updated. Check Oryx before compiling.";
      apply.hidden = applied;
      applied = true;
      apply.textContent = "Undo";
      apply.disabled = false;
    } catch {
      status.textContent =
        "Oryx could not confirm the edit. Check this key before continuing.";
    }
  };
  const popover = document.querySelector(
    ".popovers-container .popover .key-action",
  )?.parentElement;
  if (!popover) return false;
  popover.append(dialog);
  dialog.showModal();
  preview();
  text.focus();
  return true;
}
