export type CaptureTile = {
  x: number;
  y: number;
  width: number;
  height: number;
  blob: Blob;
};
export type FullPageImage = {
  width: number;
  height: number;
  tiles: CaptureTile[];
};
type StoredCapture = { id: string; image?: FullPageImage; blob?: Blob };

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("mods-full-page", 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("captures", { keyPath: "id" });
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? Error("Capture storage unavailable."));
    };
  });
}

async function save(record: StoredCapture) {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("captures", "readwrite");
      transaction.oncomplete = () => {
        resolve();
      };
      transaction.onabort = () => {
        reject(transaction.error ?? Error("Could not store screenshot."));
      };
      transaction.objectStore("captures").put(record);
    });
  } finally {
    db.close();
  }
}

async function read(id: string) {
  const db = await database();
  try {
    return await new Promise<StoredCapture | undefined>((resolve, reject) => {
      const request = db
        .transaction("captures")
        .objectStore("captures")
        .get(id);
      request.onsuccess = () => {
        resolve(request.result as StoredCapture | undefined);
      };
      request.onerror = () => {
        reject(request.error ?? Error("Could not load screenshot."));
      };
    });
  } finally {
    db.close();
  }
}

export async function pruneCaptures(keep: ReadonlySet<string>) {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("captures", "readwrite");
      const store = transaction.objectStore("captures");
      const request = store.openKeyCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        // Inspect keys without reading the stored image bytes.
        if (
          typeof cursor.primaryKey === "string" &&
          !keep.has(cursor.primaryKey)
        )
          store.delete(cursor.primaryKey);
        cursor.continue();
      };
      transaction.oncomplete = () => {
        resolve();
      };
      transaction.onabort = () => {
        reject(transaction.error ?? Error("Could not clean up screenshots."));
      };
    });
  } finally {
    db.close();
  }
}

export function saveCapture(id: string, image: FullPageImage) {
  return save({ id, image });
}
export async function readCapture(id: string) {
  return (await read(id))?.image;
}
export function saveExport(id: string, blob: Blob) {
  return save({ id, blob });
}
export async function readExport(id: string) {
  return (await read(id))?.blob;
}
export async function removeCapture(id: string) {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("captures", "readwrite");
      transaction.oncomplete = () => {
        resolve();
      };
      transaction.onabort = () => {
        reject(transaction.error ?? Error("Could not clean up screenshot."));
      };
      transaction.objectStore("captures").delete(id);
    });
  } finally {
    db.close();
  }
}
