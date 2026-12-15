// Content scripts in the extension's isolated world share this state.
const slot = Symbol.for("dovies-browser-mods.title");
type TitleState = {
  original: string;
  written: string;
  label?: string | undefined;
  responding?: boolean;
  lastWrite: number;
  writes: number;
};
const world = globalThis as typeof globalThis & {
  [slot]?: TitleState | undefined;
};

export function setTitleDecoration(
  change: Pick<TitleState, "label" | "responding">,
) {
  const current = document.title;
  const state: TitleState = world[slot] ?? {
    original: current,
    written: current,
    lastWrite: 0,
    writes: 0,
  };
  if (current !== state.written) {
    // A page can reuse the decorated title when updating its own text.
    state.original = state.responding
      ? current.replace(/^(?:◌(?: |$))+/, "")
      : current;
  }
  const previousLabel = state.label;
  const previousActivity = state.responding;
  Object.assign(state, change);
  if (state.label !== previousLabel || state.responding !== previousActivity)
    state.writes = 0;
  // Compare the same whitespace that HTML document.title returns. Otherwise
  // even our own write can look like a page edit to the mutation observers.
  const base =
    state.label?.trim().replace(/[ \t\n\r\f]+/g, " ") ?? state.original;
  const title = state.responding ? (base ? "◌ " + base : "◌") : base;
  const active = state.label || state.responding;
  world[slot] = active ? state : undefined;
  if (title === current) {
    state.written = current;
    return;
  }

  // Yield to pages that undo every write. Mutation observers can otherwise
  // keep each other running indefinitely before the next input or paint.
  const now = performance.now();
  if (now - state.lastWrite > 250) state.writes = 0;
  if (active && state.writes >= 5) return;
  state.writes++;
  state.lastWrite = now;
  state.written = title;
  document.title = title;
}
