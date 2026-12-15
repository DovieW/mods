/** Attach when needed, or share an existing debugger session owned by this extension. */
export async function attachDebugger(target: chrome.debugger.Debuggee) {
  try {
    await chrome.debugger.attach(target, "1.3");
    return true;
  } catch {
    // A different extension or DevTools can own the target. Only our own
    // session accepts commands through this extension's debugger API.
    await chrome.debugger.sendCommand(target, "Page.getFrameTree").catch(() => {
      throw Error("Chrome could not attach its debugger to this tab.");
    });
    return false;
  }
}
