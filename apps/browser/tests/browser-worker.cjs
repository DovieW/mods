const assert = require("node:assert/strict");

async function stopWorker(context, page, id) {
  const url = "chrome-extension://" + id + "/background.js";
  const cdp = await context.newCDPSession(page);
  let status;
  let restarts = 0;
  let stopped;
  const didStop = new Promise((resolve) => {
    stopped = resolve;
  });
  cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }) => {
    for (const { scriptURL, runningStatus } of versions) {
      if (scriptURL !== url) continue;
      if (runningStatus === "starting" && status === "stopped") restarts++;
      status = runningStatus;
      if (status === "stopped") stopped();
    }
  });
  let timer;
  try {
    await cdp.send("ServiceWorker.enable");
    const { targetInfos } = await cdp.send("Target.getTargets");
    const target = targetInfos.find(
      (info) => info.type === "service_worker" && info.url === url,
    );
    assert.ok(target, "Worker must be running before the deliberate stop");
    assert.equal(
      (await cdp.send("Target.closeTarget", { targetId: target.targetId }))
        .success,
      true,
    );
    await Promise.race([
      didStop,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("No worker stop event")), 5000);
      }),
    ]);
  } catch (error) {
    await cdp.detach();
    throw error;
  } finally {
    clearTimeout(timer);
  }
  return { restarts: () => restarts, close: () => cdp.detach() };
}

module.exports = { stopWorker };
