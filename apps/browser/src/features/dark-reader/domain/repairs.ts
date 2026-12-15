import { siteStyle } from "./sites";

export const repairKey = "mods.autoDark.siteStyles.v1";
export const properties = [
  "color",
  "background-color",
  "border-color",
] as const;
export const colors = [
  "page",
  "ink",
  "panel",
  "hover",
  "line",
  "muted",
  "link",
  "selected",
];
export type Repair = {
  selector: string;
  property: (typeof properties)[number];
  value: string;
};
export type Repairs = Record<string, Repair[]>;

function valid(rule: unknown): rule is Repair {
  if (
    !rule ||
    typeof rule !== "object" ||
    !("selector" in rule && "property" in rule && "value" in rule)
  )
    return false;
  const { selector, property, value } = rule;
  return (
    typeof selector === "string" &&
    selector.length <= 120 &&
    selector.split(/ > | /).length <= 5 &&
    selector
      .split(/ > | /)
      .every(
        (part) =>
          /^(?:[a-zA-Z][\w-]*)?(?:[.#][a-zA-Z_][\w-]*){0,4}$/.test(part) &&
          part.length > 0,
      ) &&
    properties.some((p) => p === property) &&
    typeof value === "string" &&
    (colors.includes(value) || /^#[\da-fA-F]{6}$/.test(value))
  );
}

export function validateRepairs(rules: unknown): Repair[] {
  if (!Array.isArray(rules) || rules.length > 30 || !rules.every(valid))
    throw Error(
      "Use up to 30 simple selectors and palette names or six-digit hex colors.",
    );
  return rules.map(({ selector, property, value }) => ({
    selector,
    property,
    value,
  }));
}

export function readRepairs(raw: unknown): Repairs {
  const result: Repairs = {};
  if (raw && typeof raw === "object")
    for (const [host, rules] of Object.entries(raw)) {
      if (!siteStyle(host)) continue;
      try {
        const safe = validateRepairs(rules);
        if (safe.length) result[host] = safe;
      } catch {
        /* Ignore invalid imported rules. */
      }
    }
  return result;
}

export function repairCss(host: string, raw: unknown) {
  if (!siteStyle(host)) return "";
  const rules = readRepairs(raw)[host];
  if (!rules) return "";
  // Important declarations in a layer outrank unlayered built-in colors, even IDs.
  return (
    "@layer bm-repair{" +
    rules
      .map(
        ({ selector, property, value }) =>
          `html ${selector}{${property}:${value.startsWith("#") ? value : "var(--bm-" + value + ")"}!important}`,
      )
      .join("\n") +
    "}"
  );
}
