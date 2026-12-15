// Keep the existing database so local API keys and saved script results survive the upgrade.
function db() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("mods-script-explanations", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("keys");
      request.result
        .createObjectStore("results", { keyPath: "id" })
        .createIndex("time", "time");
    };
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(Error("AI storage is unavailable."));
    };
  });
}

export async function aiDataTransaction<T>(
  store: "keys" | "results",
  mode: IDBTransactionMode,
  run: (table: IDBObjectStore) => IDBRequest<T>,
) {
  const connection = await db();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = connection.transaction(store, mode);
      const request = run(tx.objectStore(store));
      tx.oncomplete = () => {
        resolve(request.result);
      };
      tx.onabort = () => {
        reject(Error("AI storage could not be updated."));
      };
    });
  } finally {
    connection.close();
  }
}
