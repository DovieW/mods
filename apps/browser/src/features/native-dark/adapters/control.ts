import type { DarkControl } from "../domain/rules";

// Also executed as a serialized function in the selected main-frame document.
export function chooseDarkControl(
  expected?: DarkControl,
): DarkControl | undefined {
  if (expected?.kind === "appearance") return;
  function label(value: string | null | undefined) {
    return value?.trim().replace(/\s+/g, " ").toLocaleLowerCase() ?? "";
  }

  function visible(element: HTMLElement) {
    return (
      !element.matches(":disabled,[aria-disabled=true],[inert]") &&
      element.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      }) &&
      element.getClientRects().length > 0
    );
  }

  const candidates: { control: DarkControl; apply: () => void }[] = [];
  for (const element of [...document.querySelectorAll("select")].slice(
    0,
    100,
  )) {
    if (!visible(element)) continue;
    const labels = [...element.labels].map((node) => {
      if (!node.contains(element)) return node.textContent;
      const copy = node.cloneNode(true) as HTMLLabelElement;
      copy
        .querySelectorAll("select, input, button, textarea")
        .forEach((control) => {
          control.remove();
        });
      return copy.textContent;
    });
    const name = label(element.getAttribute("aria-label") || labels.join(" "));
    if (
      !/^(?:appearance|(?:color )?theme|color scheme|theme preference)$/.test(
        name,
      )
    )
      continue;
    const options = [...element.options]
      .slice(0, 16)
      .filter(
        (option) =>
          !option.disabled &&
          /^(?:dark|dark theme|dark mode|dark default)$/.test(
            label(option.text),
          ),
      );
    if (options.length !== 1 || options[0]?.selected) continue;
    const option = options[0];
    if (!option) continue;
    candidates.push({
      control: { kind: "select", label: name, option: label(option.text) },
      apply: () => {
        element.value = option.value;
        element.dispatchEvent(new Event("input", { bubbles: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
      },
    });
  }

  for (const element of [
    ...document.querySelectorAll<HTMLButtonElement>("button,[role=switch]"),
  ].slice(0, 250)) {
    if (!visible(element)) continue;
    const name = label(
      element.getAttribute("aria-label") || element.textContent,
    );
    const pressed =
      element.getAttribute("aria-pressed") ??
      element.getAttribute("aria-checked");
    if (pressed === "true") continue;
    const explicit =
      /^(?:enable|use|switch to|turn on) (?:the )?dark (?:mode|theme)$/.test(
        name,
      );
    const offSwitch =
      pressed === "false" && /^(?:dark mode|dark theme)$/.test(name);
    if (!explicit && !offSwitch) continue;
    candidates.push({
      control: { kind: "button", label: name },
      apply: () => {
        element.click();
      },
    });
  }

  const eligible = expected
    ? candidates.filter(
        ({ control }) =>
          expected.kind === control.kind &&
          expected.label === control.label &&
          expected.option ===
            ("option" in control ? control.option : undefined),
      )
    : candidates;
  const candidate = eligible.length === 1 ? eligible[0] : undefined;
  candidate?.apply();
  return candidate?.control;
}
