const assert = require("node:assert/strict");

async function actionPopup(page, worker) {
  const origin = `chrome-extension://${new URL(worker.url()).host}`;
  const cdp = await page.context().newCDPSession(page);
  async function findTarget(url) {
    const { targetInfos } = await cdp.send("Target.getTargets");
    return targetInfos.find((target) => target.url === url);
  }
  async function clickPopup(label) {
    await worker.evaluate(() => chrome.action.openPopup());
    let target;
    for (let count = 0; count < 40 && !target; count++) {
      target = await findTarget(origin + "/popup.html");
      if (!target) await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert(target, "Chrome did not open the real action popup.");
    const { sessionId } = await cdp.send("Target.attachToTarget", {
      targetId: target.targetId,
      flatten: false,
    });
    let seq = 0;
    const pending = new Map();
    function receive({ sessionId: id, message }) {
      if (id !== sessionId) return;
      const value = JSON.parse(message);
      pending.get(value.id)?.(value);
      pending.delete(value.id);
    }
    cdp.on("Target.receivedMessageFromTarget", receive);
    async function send(method, params) {
      const id = ++seq;
      const result = new Promise((resolve) => pending.set(id, resolve));
      await cdp.send("Target.sendMessageToTarget", {
        sessionId,
        message: JSON.stringify({ id, method, params }),
      });
      const data = await Promise.race([
        result,
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ]);
      if (data?.error) throw Error(data.error.message);
      return data?.result;
    }
    try {
      let targetButton;
      for (let count = 0; count < 50 && !targetButton; count++) {
        const response = await send("Runtime.evaluate", {
          expression: `(() => {
            const button = [...document.querySelectorAll("button")].find((e) =>
              e.textContent.trim() === ${JSON.stringify(label)} || e.getAttribute("aria-label") === ${JSON.stringify(label)});
            return button && !button.disabled ? button.getBoundingClientRect().toJSON() : null;
          })()`,
          returnByValue: true,
        });
        targetButton = response?.result?.value;
        if (!targetButton)
          await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert(targetButton, `Missing popup action ${label}`);
      const x = targetButton.x + targetButton.width / 2;
      const y = targetButton.y + targetButton.height / 2;
      await send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x,
        y,
        button: "left",
        clickCount: 1,
      });
      await send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x,
        y,
        button: "left",
        clickCount: 1,
      });
      for (let count = 0; count < 70; count++) {
        if (!(await findTarget(origin + "/popup.html"))) return;
        await new Promise((resolve) => setTimeout(resolve, 45));
      }
      const body = await send("Runtime.evaluate", {
        expression: "document.body.innerText",
        returnByValue: true,
      });
      throw Error(`Chrome kept the popup open: ${body?.result?.value}`);
    } finally {
      cdp.off("Target.receivedMessageFromTarget", receive);
      await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => {});
    }
  }
  return clickPopup;
}

module.exports = { actionPopup };
