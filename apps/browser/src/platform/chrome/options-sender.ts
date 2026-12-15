export function isOptionsSender(sender: chrome.runtime.MessageSender) {
  return (
    sender.id === chrome.runtime.id &&
    sender.frameId === 0 &&
    sender.url?.split(/[?#]/, 1)[0] === chrome.runtime.getURL("options.html")
  );
}
