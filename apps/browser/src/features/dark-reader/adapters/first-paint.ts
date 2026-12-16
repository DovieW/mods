// The isolated world is shared by this extension's scripts in one document.
const finish = Symbol.for("mods.autoDark.reveal");
const world = globalThis as typeof globalThis & { [finish]?: () => void };
export function revealPage() {
  world[finish]?.();
}

export function protectFirstPaint() {
  if (
    chrome.extension.inIncognitoContext ||
    document.contentType !== "text/html"
  )
    return;
  // A temporary scrim leaves the underlying colors and hit testing intact for
  // brightness detection. A constructed sheet works even before <html> exists.
  const sheet = new CSSStyleSheet({ media: "screen" });
  sheet.replaceSync(`html:root::before {
    content:""!important; position:fixed!important; inset:0!important;
    pointer-events:none!important; z-index:2147483647!important;
    background:rgba(13,17,23,.93)!important;
  }`);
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
}
