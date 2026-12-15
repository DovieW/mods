// The choice index is advisory. This function authorizes the control again in the live document.
export function themeCandidates(selection?: string, excluded: string[] = []) {
  const buttons = document.querySelectorAll<HTMLElement>(
    "button,[role=menuitem],[role=menuitemradio],[role=switch],[role=radio]",
  );
  const available = new Map<string, { element: HTMLElement; dark: boolean }>();
  const ambiguous = new Set<string>();
  for (let index = 0; index < Math.min(buttons.length, 350); index++) {
    const element = buttons.item(index);
    if (
      element.closest("a[href],[inert]") ||
      element.matches(
        ":disabled,[aria-disabled=true],[aria-pressed=true],[aria-checked=true]",
      ) ||
      !element.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      }) ||
      (element instanceof HTMLButtonElement &&
        element.form &&
        element.type === "submit")
    )
      continue;
    const label = (
      element.getAttribute("aria-label") ||
      element.textContent ||
      ""
    )
      .trim()
      .replace(/\s+/g, " ")
      .toLocaleLowerCase();
    if (excluded.includes(label)) continue;
    const dark =
      /^(?:(?:use|enable|turn on|switch to) )?(?:dark mode|dark theme|dark default|night mode|lights out)$/.test(
        label,
      ) ||
      (label === "dark" &&
        !!element.closest(
          '[role=menu],[role=radiogroup],[role=dialog],[aria-label*="theme" i]',
        ));
    const appearance =
      /^(?:appearance|theme(?: settings)?|color (?:theme|mode|scheme)|display settings)$/.test(
        label,
      );
    const settingsPopup =
      /^(?:settings|preferences)$/.test(label) &&
      /^(?:true|menu|dialog)$/.test(
        element.getAttribute("aria-haspopup") ?? "",
      );
    if (!dark && !appearance && !settingsPopup) continue;
    if (available.has(label)) ambiguous.add(label);
    available.set(label, { element, dark });
  }
  if (selection) {
    const target = available.get(selection);
    if (!target || ambiguous.has(selection)) return { candidates: [] };
    target.element.click();
    return { candidates: [], applied: { label: selection, dark: target.dark } };
  }
  return {
    candidates: [...available.keys()]
      .filter((label) => !ambiguous.has(label))
      .slice(0, 24),
  };
}

export async function restoreThemePath(path: readonly string[], label: string) {
  for (const step of [...path, label]) {
    const result = themeCandidates(step).applied;
    if (!result || result.dark !== (step === label)) return;
    if (!result.dark)
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 160);
      });
  }
}
