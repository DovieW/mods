export async function regex(query: string, rows: [number, string][]) {
  const worker = new Worker(new URL("./search-worker.ts", import.meta.url), {
    type: "module",
  });
  let timer = 0;
  try {
    return await new Promise<number[]>((resolve, reject) => {
      timer = window.setTimeout(() => {
        reject(Error("Regex took too long. Simplify it and retry."));
      }, 1500);
      worker.onmessage = (e: MessageEvent<number[] | null>) => {
        if (e.data) resolve(e.data);
        else reject(Error("Invalid regular expression."));
      };
      worker.postMessage({ query, rows });
    });
  } finally {
    window.clearTimeout(timer);
    worker.terminate();
  }
}
