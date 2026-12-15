import { matchesPinRule, type PinRuleReply } from "../domain/rules";
import { loadPinRules } from "./storage";

export async function sendPinRule(request: unknown) {
  const reply = await chrome.runtime.sendMessage<
    unknown,
    PinRuleReply | undefined
  >(request);
  if (reply && "ok" in reply) return reply;
  throw Error(reply?.error ?? "Could not update pin rules.");
}

export async function readPinRulePreview() {
  const rules = (await loadPinRules()).filter(({ onLoad }) => onLoad);
  return (url: string) => matchesPinRule(rules, url);
}
