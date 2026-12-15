export function allowTabMono() {
  return chrome.permissions.request({ permissions: ["tabCapture"] });
}
export async function tabMonoActive(tabId: number) {
  const capture = chrome.tabCapture as typeof chrome.tabCapture | undefined;
  if (!capture) return false;
  return (await capture.getCapturedTabs()).some(
    (tab) => tab.tabId === tabId && tab.status === "active",
  );
}
