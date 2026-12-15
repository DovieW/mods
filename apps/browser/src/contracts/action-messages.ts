export function succeeded(value: unknown): value is { ok: true } {
  return (
    !!value && typeof value === "object" && "ok" in value && value.ok === true
  );
}
