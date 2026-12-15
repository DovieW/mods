self.addEventListener(
  "message",
  (event: MessageEvent<{ query: string; rows: [number, string][] }>) => {
    try {
      const pattern = new RegExp(event.data.query, "iu");
      self.postMessage(
        event.data.rows
          .filter(([, text]) => pattern.test(text))
          .map(([id]) => id),
      );
    } catch {
      self.postMessage(null);
    }
  },
);
