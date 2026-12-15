// One local raster file per Chrome profile. Keep image bytes out of sync and preferences.
function fileStore(write?: Blob | null) {
  return new Promise<Blob | undefined>((resolve, reject) => {
    const open = indexedDB.open("mods.newTab.wallpaper", 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore("images");
    };
    open.onerror = () => {
      reject(Error("Cannot open local image storage."));
    };
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(
        "images",
        write === undefined ? "readonly" : "readwrite",
      );
      const store = tx.objectStore("images");
      const request =
        write === undefined
          ? store.get("current")
          : write === null
            ? store.delete("current")
            : store.put(write, "current");
      tx.oncomplete = () => {
        db.close();
        resolve(request.result instanceof Blob ? request.result : undefined);
      };
      tx.onabort = () => {
        db.close();
        reject(Error("Cannot access the local background image."));
      };
    };
  });
}
export async function saveImage(file: File | null) {
  if (!file) return fileStore(null);
  if (
    !["image/png", "image/jpeg", "image/webp", "image/avif"].includes(
      file.type,
    ) ||
    file.size > 20 * 1024 * 1024
  )
    throw Error("Choose a PNG, JPEG, WebP or AVIF up to 20 MB.");
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 4096 / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(
      Math.max(1, Math.round(bitmap.width * scale)),
      Math.max(1, Math.round(bitmap.height * scale)),
    );
    const context = canvas.getContext("2d");
    if (!context) throw Error("Cannot draw the image.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    await fileStore(
      await canvas.convertToBlob({ type: "image/webp", quality: 0.94 }),
    );
  } finally {
    bitmap.close();
  }
}
export async function imageUrl() {
  const file = await fileStore();
  return file ? URL.createObjectURL(file) : "";
}
