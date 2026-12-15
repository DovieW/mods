const key = "mods.assistant.codex.localhost";
type LocalSettings = { enabled: boolean; token: string };

export async function readLocalCodex(): Promise<LocalSettings> {
  const value: unknown = (await chrome.storage.local.get(key))[key];
  if (!value || typeof value !== "object") return { enabled: false, token: "" };
  return {
    enabled: "enabled" in value && value.enabled === true,
    token:
      "token" in value && typeof value.token === "string" ? value.token : "",
  };
}

export async function saveLocalCodex(enabled: boolean, token: string) {
  await chrome.storage.local.set({ [key]: { enabled, token } });
}

export function localCodexPort(token: string) {
  const socket = new WebSocket("ws://127.0.0.1:8878/codex");
  const messages = new Set<(value: unknown) => void>();
  const disconnects = new Set<() => void>();
  const queue: unknown[] = [];
  socket.addEventListener("open", () => {
    socket.send(JSON.stringify({ token }));
    for (const message of queue) socket.send(JSON.stringify(message));
    queue.length = 0;
  });
  socket.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (typeof event.data !== "string") return;
    try {
      const value: unknown = JSON.parse(event.data);
      for (const listener of messages) listener(value);
    } catch {
      socket.close();
    }
  });
  socket.addEventListener("close", () => {
    for (const listener of disconnects) listener();
  });
  return {
    onMessage: {
      addListener: (listener: (value: unknown) => void) => {
        messages.add(listener);
      },
    },
    onDisconnect: {
      addListener: (listener: () => void) => {
        disconnects.add(listener);
      },
    },
    disconnect() {
      socket.close();
    },
    postMessage(value: unknown) {
      if (socket.readyState === WebSocket.CONNECTING) queue.push(value);
      else if (socket.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify(value));
      else throw Error("Localhost connection closed.");
    },
  };
}

export function pairLocalCodex(code: string) {
  return new Promise<void>((resolve, reject) => {
    let paired = false;
    const socket = new WebSocket("ws://127.0.0.1:8878/codex");
    const timer = setTimeout(() => {
      socket.close();
      reject(Error("Localhost pairing timed out."));
    }, 10000);
    socket.addEventListener("open", () => {
      socket.send(JSON.stringify({ pair: code.trim() }));
    });
    socket.addEventListener("message", (event: MessageEvent<unknown>) => {
      if (typeof event.data !== "string") return;
      const value: unknown = JSON.parse(event.data);
      if (
        !value ||
        typeof value !== "object" ||
        !("paired" in value) ||
        typeof value.paired !== "string"
      )
        return;
      paired = true;
      void saveLocalCodex(true, value.paired).then(resolve, reject);
      clearTimeout(timer);
      socket.close();
    });
    socket.addEventListener("close", () => {
      clearTimeout(timer);
      if (!paired)
        reject(Error("Pairing failed. Check the helper and its pairing code."));
    });
  });
}
