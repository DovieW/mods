export type BookmarkScope = "folders" | "bookmarks";
export type BookmarkPlacement = "current" | "near" | "end";

export function isBookmarkScope(value: unknown): value is BookmarkScope {
  return value === "folders" || value === "bookmarks";
}

export type BookmarkAction =
  "manager" | "copy-url" | "copy-domain" | "copy-path";
export type BookmarkRequest = {
  source: { id: number; url: string };
  bookmarkId: string;
  placement: BookmarkPlacement | BookmarkAction | "save";
};

export function parseBookmarkRequest(
  value: unknown,
): BookmarkRequest | undefined {
  if (!value || typeof value !== "object") return;
  const { source, bookmarkId, placement } = value as Record<string, unknown>;
  if (!source || typeof source !== "object") return;
  const { id, url } = source as Record<string, unknown>;
  if (
    typeof id !== "number" ||
    !Number.isSafeInteger(id) ||
    id < 0 ||
    typeof url !== "string" ||
    url.length > 16000 ||
    typeof bookmarkId !== "string" ||
    bookmarkId.length === 0 ||
    bookmarkId.length > 128 ||
    (placement !== "current" &&
      placement !== "near" &&
      placement !== "end" &&
      placement !== "manager" &&
      placement !== "copy-url" &&
      placement !== "copy-domain" &&
      placement !== "copy-path" &&
      placement !== "save")
  )
    return;
  return { source: { id, url }, bookmarkId, placement };
}
