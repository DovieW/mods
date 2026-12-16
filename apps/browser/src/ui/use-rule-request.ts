import { useEffect, useRef } from "react";

// Resolve only within the current editor profile. A duplicate opens an unsaved draft.
export function useRuleRequest<T extends { id: string }>(
  request: string,
  rules: readonly T[] | undefined,
  open: (rule: T, id: string | null) => void,
  fail: (message: string) => void,
) {
  const handled = useRef("");
  useEffect(() => {
    if (!rules || handled.current === request) return;
    handled.current = request;
    if (!request.startsWith("edit-") && !request.startsWith("copy-")) return;
    const rule = rules.find((item) => item.id === request.slice(5));
    if (!rule) {
      fail("This rule is no longer available in this profile.");
      return;
    }
    open(rule, request.startsWith("copy-") ? null : rule.id);
  }, [rules, request, open, fail]);
}
