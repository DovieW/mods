import data from "@doview/mods-shared/actions/catalog.json";
import {
  emptyLibrary,
  localLibrary,
  inspectPublication,
  type LocalLibrary,
  type Routine,
  type Spec,
  type Values,
} from "@doview/mods-shared/actions/typescript";

export const specs: readonly Spec[] = data.actions.filter(
  (a) => a.platform === "browser",
);
type Bindings = Record<string, string>;
export type Saved = LocalLibrary & {
  bindings: Bindings;
  slots: string[];
  connection?: string;
};
const template: Routine = {
  version: 1,
  platform: "browser",
  id: "desk",
  name: "Open my desk tabs",
  description: "Reopen a saved group from this browser.",
  steps: [{ action: "tabs.open-group", parameters: { group: "desk" } }],
};
export function blank(): Saved {
  return { ...emptyLibrary(), bindings: {}, slots: ["", "", ""] };
}
export function browserLibrary(data: Saved) {
  return localLibrary("browser", specs, data, [template]);
}
export function resources(
  data: Saved,
  id: string,
  inputs: Values = {},
  book = browserLibrary(data),
) {
  const needed = new Set<string>();
  const permissions = new Set<string>();
  let site = false;
  // A resource originates as a root input or a literal on a call or action.
  // Child input names can differ from those in the caller.
  const types = new Map(book.list().map((r) => [r.id, r.inputs ?? {}]));
  function collect(
    kinds: Record<string, string>,
    params: Record<string, unknown>,
  ) {
    for (const [key, kind] of Object.entries(kinds)) {
      const alias = params[key];
      if (
        (kind === "url" || kind === "group") &&
        typeof alias === "string" &&
        alias
      )
        needed.add(kind + "/" + alias);
    }
  }
  collect(types.get(id) ?? {}, inputs);
  for (const { step } of book.preview(id)) {
    if (!step) continue;
    if ("call" in step) {
      collect(types.get(step.call) ?? {}, step.parameters ?? {});
    } else if ("action" in step) {
      const spec = specs.find((item) => item.id === step.action);
      if (!spec) continue;
      if (step.action === "dark.set") site = true;
      for (const permit of spec.requires) permissions.add(permit);
      collect(spec.inputs, step.parameters ?? {});
    }
  }
  return { needed: [...needed], permissions: [...permissions], site };
}
export async function inspect(raw: string, data: Saved) {
  const managed = await inspectPublication(raw, "browser", specs, data.managed);
  browserLibrary({ ...data, managed });
  return managed;
}
export function validAddress(value: string) {
  const address = URL.parse(value);
  if (
    !address ||
    address.protocol !== "https:" ||
    address.username ||
    address.password ||
    value.length > 2048
  )
    throw Error("Enter an HTTPS address without credentials.");
  return address.href;
}
export function listed(data: Saved) {
  const index = browserLibrary(data);
  return index
    .list()
    .filter((item) => index.enabled(item.id))
    .map((item) => ({
      id: item.id,
      name: item.name,
      setup:
        Object.keys(item.inputs ?? {}).length > 0 ||
        resources(data, item.id, {}, index).needed.some(
          (k) => !data.bindings[k],
        ),
    }));
}
