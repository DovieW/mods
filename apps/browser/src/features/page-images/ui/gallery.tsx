import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Check, Copy, Expand, Image as ImageIcon, X } from "lucide-react";
import { ModIcon } from "../../../ui/mod-icon";
import {
  loadGallery,
  type ImageGallery,
  type PageImage,
} from "../adapters/gallery";
import { allowImageHosts, copyImages } from "../adapters/copy";

function name(image: PageImage, index: number) {
  if (image.label) return image.label;
  if (image.url.startsWith("http")) {
    const filename = new URL(image.url).pathname.split("/").pop();
    if (filename) return filename;
  }
  return `Image ${index + 1}`;
}

function Preview({
  image,
  label,
  close,
}: {
  image: PageImage;
  label: string;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="image-preview"
      aria-label={label}
      onClose={close}
    >
      <div className="image-preview-bar">
        <strong>{label}</strong>
        <button
          type="button"
          aria-label="Close preview"
          onClick={() => dialog.current?.close()}
        >
          <X size={17} />
        </button>
      </div>
      <img src={image.url} alt={image.label} referrerPolicy="no-referrer" />
    </dialog>
  );
}

function ImageTile({
  image,
  label,
  marked,
  busy,
  select,
  preview,
  copy,
}: {
  image: PageImage;
  label: string;
  marked: boolean;
  busy: boolean;
  select: (range: boolean) => void;
  preview: () => void;
  copy: () => void;
}) {
  const [size, setSize] = useState(
    image.width ? `${image.width} × ${image.height}` : "",
  );
  return (
    <li className="image-tile" data-selected={marked}>
      <button
        type="button"
        className="image-thumb"
        aria-pressed={marked}
        aria-label={`Select ${label}`}
        onClick={(event) => {
          select(event.shiftKey);
        }}
      >
        <img
          src={image.url}
          alt=""
          loading="lazy"
          decoding="async"
          onLoad={(event) => {
            const { naturalWidth, naturalHeight } = event.currentTarget;
            setSize(naturalWidth ? `${naturalWidth} × ${naturalHeight}` : "");
          }}
          referrerPolicy="no-referrer"
        />
        <span className="image-check" aria-hidden="true">
          {marked && <Check size={14} />}
        </span>
      </button>
      <div className="image-details">
        <div className="image-meta">
          <span title={label}>{label}</span>
          {size && <small>{size}</small>}
        </div>
        <button
          type="button"
          aria-label={`Preview ${label}`}
          title="Preview"
          onClick={preview}
        >
          <Expand size={15} />
        </button>
        <button
          type="button"
          aria-label={`Copy ${label}`}
          title="Copy image"
          disabled={busy}
          onClick={copy}
        >
          <Copy size={15} />
        </button>
      </div>
    </li>
  );
}

function Gallery({ gallery }: { gallery: ImageGallery }) {
  const { images } = gallery;
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [preview, setPreview] = useState<number>();
  const [feedback, setFeedback] = useState("");
  const [origins, setOrigins] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const last = useRef<number | undefined>(undefined);
  const chosen = images.filter((_, index) => selected.has(index));
  const previewImage = preview === undefined ? undefined : images[preview];

  function select(index: number, range: boolean) {
    const next = new Set(selected);
    if (range && last.current !== undefined) {
      for (
        let row = Math.min(index, last.current);
        row <= Math.max(index, last.current);
        row++
      )
        next.add(row);
    } else if (next.has(index)) next.delete(index);
    else next.add(index);
    last.current = index;
    setSelected(next);
  }

  async function copy(items: PageImage[], sheet = false) {
    setBusy(true);
    setOrigins([]);
    setFeedback(
      `Preparing ${items.length} ${items.length === 1 ? "image" : "images"}…`,
    );
    try {
      const result = await copyImages(gallery, items, sheet);
      setOrigins(result.origins);
      if (result.copied === 0) {
        setFeedback(
          `Could not copy ${items.length === 1 ? "the image" : "these images"}.`,
        );
        return;
      }
      const copied = `Copied ${result.copied} ${result.copied === 1 ? "image" : "images"}${sheet ? " as a contact sheet" : ""}.`;
      setFeedback(
        result.skipped
          ? `${copied} Skipped ${result.skipped} unavailable or oversized.`
          : copied,
      );
    } catch {
      setFeedback(
        "Could not write to the clipboard. Try fewer images or copy a contact sheet.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function grant() {
    const result = await allowImageHosts(origins).catch(() => false);
    setFeedback(
      result
        ? "Image access granted. Try copying again."
        : "Image access was declined.",
    );
    if (result) setOrigins([]);
  }

  return (
    <main className="image-gallery">
      <header className="image-header">
        <div className="image-heading">
          <ModIcon name="screenshots" />
          <div>
            <h1>Page images</h1>
            <p title={gallery.title}>
              {gallery.title || new URL(gallery.pageUrl).hostname}
            </p>
          </div>
        </div>
        <div className="image-toolbar" aria-label="Gallery actions">
          <span className="image-count">
            {images.length} {images.length === 1 ? "image" : "images"}
            {selected.size ? ` · ${selected.size} selected` : ""}
          </span>
          {selected.size > 0 && (
            <button
              type="button"
              onClick={() => {
                setSelected(new Set());
                last.current = undefined;
              }}
            >
              Clear selection
            </button>
          )}
          <button
            type="button"
            className="image-primary"
            disabled={busy || !selected.size}
            onClick={() => void copy(chosen)}
          >
            <Copy size={15} /> Copy selected
          </button>
          <button
            type="button"
            disabled={busy || !images.length}
            onClick={() => void copy(images)}
          >
            Copy all
          </button>
          <button
            type="button"
            disabled={busy || !images.length}
            onClick={() => void copy(chosen.length ? chosen : images, true)}
          >
            Copy as contact sheet
          </button>
        </div>
        {gallery.limited && (
          <p className="image-notice">
            This page exceeded the scan limit. The gallery shows the images
            found within that limit.
          </p>
        )}
        <div className="image-status">
          <span role="status">{feedback}</span>
          {origins.length > 0 && (
            <button type="button" onClick={() => void grant()}>
              Allow image access
            </button>
          )}
        </div>
      </header>
      {images.length === 0 ? (
        <section className="image-empty">
          <ImageIcon size={28} />
          <h2>No images found</h2>
          <p>Open Page images again after the page has loaded.</p>
        </section>
      ) : (
        <ul className="image-grid" aria-label="Images from the page">
          {images.map((image, index) => (
            <ImageTile
              key={image.url}
              image={image}
              label={name(image, index)}
              marked={selected.has(index)}
              busy={busy}
              select={(range) => {
                select(index, range);
              }}
              preview={() => {
                setPreview(index);
              }}
              copy={() => void copy([image])}
            />
          ))}
        </ul>
      )}
      {previewImage && preview !== undefined && (
        <Preview
          image={previewImage}
          label={name(previewImage, preview)}
          close={() => {
            setPreview(undefined);
          }}
        />
      )}
    </main>
  );
}

function PageImages() {
  const [gallery, setGallery] = useState<ImageGallery>();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void loadGallery()
      .then(setGallery, () => {})
      .finally(() => {
        setReady(true);
      });
  }, []);
  if (gallery) return <Gallery gallery={gallery} />;
  return (
    <main className="image-gallery">
      <h1>Page images</h1>
      <p role="status">
        {ready
          ? "Open Page images from the command palette on a web page to start a gallery."
          : "Opening gallery…"}
      </p>
    </main>
  );
}

export function mountPageImages() {
  const app = document.getElementById("app");
  if (app) createRoot(app).render(<PageImages />);
}
