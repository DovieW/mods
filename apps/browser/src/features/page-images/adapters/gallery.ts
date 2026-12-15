export type PageImage = {
  url: string;
  label: string;
  width: number;
  height: number;
};

export type ImageGallery = {
  id: string;
  title: string;
  tabId: number;
  documentId: string;
  pageUrl: string;
  images: PageImage[];
  limited: boolean;
};

export const galleryKey = "pendingPageImageGallery";

export async function loadGallery() {
  const id = window.location.hash.slice(1);
  if (!/^[a-f0-9-]{36}$/.test(id)) return;
  const values = await chrome.storage.session.get(galleryKey);
  const gallery = values[galleryKey] as ImageGallery | undefined;
  if (gallery?.id !== id) return;
  return gallery;
}
