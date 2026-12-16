// The isolated world is shared by this extension's scripts in one document.
const finish = Symbol.for("mods.autoDark.reveal");
const world = globalThis as typeof globalThis & { [finish]?: () => void };
export function revealPage() {
  world[finish]?.();
}

const known = Symbol.for("mods.autoDark.known");
export function startedKnownTheme() {
  return Reflect.has(globalThis, known);
}
export function startKnownTheme() {
  if (!start(true)) return;
  Reflect.set(globalThis, known, true);
  // Start loading the engine while the parser is still building the page.
  void chrome.runtime
    .sendMessage({ type: "mods.auto-dark.apply" })
    .then((ok: unknown) => {
      if (ok !== true) revealPage();
    }, revealPage);
}

export function protectFirstPaint() {
  if (!startedKnownTheme()) start(false);
}

function start(learned: boolean) {
  if (
    chrome.extension.inIncognitoContext ||
    document.contentType !== "text/html"
  )
    return;
  // A temporary scrim leaves the underlying colors and hit testing intact for
  // brightness detection. A constructed sheet works even before <html> exists.
  revealPage();
  const sheet = new CSSStyleSheet({ media: "screen" });
  sheet.replaceSync(
    learned
      ? `html:root,html:root body {
    background-color:#181a1b!important; color:#e8e6e3!important; color-scheme:dark!important
  }`
      : `html:root::before {
    content:""!important; position:fixed!important; inset:0!important;
    pointer-events:none!important; z-index:2147483647!important;
    background:rgba(13,17,23,.93)!important;
  }`,
  );
  document.adoptedStyleSheets.push(sheet);
  function remove() {
    clearTimeout(timer);
    Reflect.deleteProperty(world, finish);
    const index = document.adoptedStyleSheets.indexOf(sheet);
    if (index >= 0) document.adoptedStyleSheets.splice(index, 1);
  }
  // Fail open even when the worker disappears during an extension update.
  const timer = setTimeout(remove, 2500);
  world[finish] = remove;
  return true;
}
