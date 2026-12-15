import { sha256 } from "../../../platform/crypto/sha256";
import type { Model } from "../domain/classify";
const key = "mods.sortTabs.progress";
// Only replay a prefix of an identical request sequence in this Chrome session.
export async function resume(model: Model, scope: string, signal: AbortSignal) {
  type Step = { hash: string; value: unknown };
  const previous = (await chrome.storage.session.get(key))[key] as
    Step[] | undefined;
  const steps: Step[] = [];
  async function request<T>(input: unknown, send: () => Promise<T>) {
    signal.throwIfAborted();
    const hash = await sha256(
      JSON.stringify([scope, steps.at(-1)?.hash, input]),
    );
    const old = previous?.[steps.length];
    const value = old?.hash === hash ? (old.value as T) : await send();
    steps.push({ hash, value });
    await chrome.storage.session.set({ [key]: steps });
    return value;
  }
  const cached: Model = {
    discover: (...args) => request(args, () => model.discover(...args)),
    choose: (items, options) =>
      request([items, items.map(options)], () => model.choose(items, options)),
  };
  return { cached, clear: () => chrome.storage.session.remove(key) };
}
