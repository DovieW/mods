const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const WebSocket = require("ws");
const { once } = require("node:events");
(async () => {
  const child = spawn(process.argv[2], ["browser-codex", "localhost"], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  let logs = "";
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("Helper startup timed out")),
      10000,
    );
    child.stderr.on("data", (chunk) => {
      logs += chunk;
      const code = logs.match(/[a-f0-9]{64}/)?.[0];
      if (code) {
        clearTimeout(timer);
        resolve(code);
      }
    });
    child.on("error", reject);
  });
  const origin = "chrome-extension://heohbljjdnlklnheaohejlgkakcbfdhe";
  const connect = async () => {
    const ws = new WebSocket("ws://127.0.0.1:8878/codex", { origin });
    await once(ws, "open");
    return ws;
  };
  try {
    const wrong = new WebSocket("ws://127.0.0.1:8878/codex", {
      origin: "https://example.com",
    });
    const [error] = await once(wrong, "error");
    assert.match(error.message, /403/);
    const pair = await connect();
    const paired = once(pair, "message");
    pair.send(JSON.stringify({ pair: code }));
    const token = JSON.parse((await paired)[0]).paired;
    assert.equal(typeof token, "string");
    pair.close();
    const repeated = await connect();
    const closed = once(repeated, "close");
    repeated.send(JSON.stringify({ pair: code }));
    await closed;
    const invalid = await connect();
    const rejected = once(invalid, "close");
    invalid.send(JSON.stringify({ token: "wrong" }));
    await rejected;
    const session = await connect();
    session.send(JSON.stringify({ token }));
    const ready = once(session, "message");
    session.send(
      JSON.stringify({
        action: "codex-session",
        protocol: 1,
        profile: "f".repeat(64),
      }),
    );
    assert.equal(JSON.parse((await ready)[0]).event, "codex-ready");
    const response = once(session, "message");
    session.send(
      JSON.stringify({
        action: "codex-rpc",
        message: {
          id: 1,
          method: "initialize",
          params: {
            clientInfo: { name: "localhost_test", version: "1" },
            capabilities: { experimentalApi: true },
          },
        },
      }),
    );
    assert.equal(JSON.parse((await response)[0]).message.id, 1);
    session.close();
    console.log(
      "Localhost pairing, origin, token, replay and Codex initialization passed.",
    );
  } finally {
    child.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
