import { readRuleSettings } from "./storage";

export async function showBlockedPage() {
  const message = document.getElementById("reason");
  const id = new URL(location.href).searchParams.get("rule");
  if (!message || !id) return;
  const { rules } = await readRuleSettings();
  const rule = rules.find(
    (value) => value.action === "block-site" && value.id === id,
  );
  if (rule) message.textContent = rule.detail || rule.name;
}
