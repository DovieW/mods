import { useEffect, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { Checkbox } from "../../../ui/checkbox";
import {
  choosePage,
  readChoice,
  customize,
  watchChoice,
} from "../adapters/pages";
import {
  pages,
  illustrated,
  type PageId,
  looks,
  defaults,
  type Settings,
} from "../domain/pages";
import { saveImage, imageUrl } from "../adapters/wallpaper";
import { quotes } from "../domain/quote";
import "./chooser.css";

export function PageChooser({ apply }: { apply?: () => void }) {
  const [choice, update] = useState(readChoice);
  const [image, setImage] = useState("");
  const [loading, setLoading] = useState(false);
  const [message, report] = useState("");
  useEffect(
    () =>
      watchChoice(() => {
        update(readChoice());
        report("");
      }),
    [],
  );
  useEffect(() => {
    let disposed = false;
    let url = "";
    void imageUrl()
      .then((next) => {
        if (disposed) {
          if (next) URL.revokeObjectURL(next);
          return;
        }
        url = next;
        setImage(next);
      })
      .catch(() => {
        report("Could not load the local image.");
      });
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [choice.imageId]);
  async function upload(file: File | null) {
    setLoading(true);
    try {
      await saveImage(file);
      const id = file ? crypto.randomUUID() : "";
      save(() => {
        customize("custom", { ...choice, imageId: id });
      });
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not save this image.");
    } finally {
      setLoading(false);
    }
  }
  function save(write: () => void) {
    try {
      write();
    } catch {
      report("Could not save. Check your local storage and try again.");
      return;
    }
    update(readChoice());
    report(
      apply && location.hash === "#draft"
        ? "Saved for new tabs. Your draft stays here."
        : "Saved for new tabs.",
    );
    apply?.();
  }
  function change(patch: Partial<Settings>) {
    save(() => {
      customize(choice.page, { ...choice, ...patch });
    });
  }
  function toggle(
    key: "motion" | "clock" | "date" | "author" | "quoteDate" | "quotePanel",
    label: string,
  ) {
    return (
      <label>
        <Checkbox
          checked={choice[key]}
          onCheckedChange={(value) => {
            change({ [key]: value === true });
          }}
        />
        {label}
      </label>
    );
  }
  function select(
    key:
      | "format"
      | "font"
      | "position"
      | "dim"
      | "quote"
      | "quoteFont"
      | "quoteSize"
      | "quoteStyle"
      | "quoteAlign"
      | "quotePlace"
      | "fit"
      | "anchor",
    label: string,
    values: string[],
  ) {
    return (
      <label>
        {label}
        <select
          value={choice[key]}
          onChange={(event) => {
            change({ [key]: event.currentTarget.value });
          }}
        >
          {values.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
          {key === "quote" &&
            quotes.map((entry, index) => (
              <option key={entry.text} value={String(index)}>
                {entry.text}
              </option>
            ))}
        </select>
      </label>
    );
  }
  function range(
    key: "brightness" | "blur" | "zoom",
    label: string,
    min: number,
    max: number,
  ) {
    return (
      <label>
        {label} · {choice[key]}
        {key === "blur" ? " px" : "%"}
        <input
          type="range"
          aria-label={label}
          min={min}
          max={max}
          value={choice[key]}
          onChange={(event) => {
            change({ [key]: event.currentTarget.valueAsNumber });
          }}
        />
      </label>
    );
  }
  function card([id, name]: readonly [PageId, string]) {
    const selected = id === choice.page;
    return (
      <button
        type="button"
        key={id}
        className="nt-option"
        aria-pressed={selected}
        onClick={() => {
          save(() => {
            choosePage(id);
          });
        }}
      >
        <span
          aria-hidden="true"
          className="nt-preview"
          data-scene={id}
          style={
            id === "custom" && image
              ? { backgroundImage: "url(" + image + ")" }
              : undefined
          }
        >
          {id === "chrome" ? (
            <span className="nt-browser" />
          ) : id === "chat" ? (
            <span className="nt-chat">ChatGPT</span>
          ) : id === "clock" ||
            (illustrated(id) && (!selected || choice.clock)) ? (
            "10:08"
          ) : null}
        </span>
        <span className="nt-name">{name}</span>
      </button>
    );
  }
  return (
    <section
      style={
        choice.page === "custom"
          ? ({
              "--wallpaper": image ? "url(" + image + ")" : "none",
              "--wallpaper-color": choice.base,
            } as CSSProperties)
          : undefined
      }
      id="new-tab-pages"
      tabIndex={-1}
      className="nt-chooser"
      aria-label="New Tab pages"
    >
      <div className="nt-grid">{pages.slice(0, 5).map(card)}</div>
      <div className="nt-header">
        <h3>Illustrations</h3>
        <span>20 scenes × 10 styles</span>
      </div>
      <div className="nt-grid nt-scenes">{pages.slice(5, 15).map(card)}</div>
      <div className="nt-header">
        <h3>Machine learning</h3>
      </div>
      <div className="nt-grid nt-scenes">{pages.slice(15, -1).map(card)}</div>
      <div className="nt-header">
        <h3>Your background</h3>
      </div>
      <div className="nt-grid">{pages.slice(-1).map(card)}</div>
      {choice.page === "custom" && (
        <>
          <div className="nt-header">
            <label>
              Local image
              <input
                type="file"
                disabled={loading}
                accept="image/png,image/jpeg,image/webp,image/avif"
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  if (file) void upload(file);
                }}
              />
            </label>
            {image && (
              <button
                className="nt-reset"
                type="button"
                disabled={loading}
                onClick={() => {
                  void upload(null);
                }}
              >
                Remove image
              </button>
            )}
          </div>
          <p className="nt-foot">
            JPEG, PNG, WebP or AVIF up to 20 MB. Saved only on this device.
            Leave empty for a solid color.
          </p>
          <div className="nt-fields">
            <label>
              Background color
              <input
                type="color"
                value={choice.base}
                onChange={(e) => {
                  change({ base: e.currentTarget.value });
                }}
              />
            </label>
            {select("fit", "Image fit", ["Fill", "Fit", "Stretch", "Tile"])}
            {select("anchor", "Focal point", [
              "Center",
              "Top",
              "Bottom",
              "Left",
              "Right",
            ])}
            {range("zoom", "Zoom", 100, 200)}
            {range("brightness", "Brightness", 10, 150)}
            {range("blur", "Blur", 0, 30)}
          </div>
        </>
      )}
      {illustrated(choice.page) && (
        <>
          <div className="nt-header">
            <h3>{pages.find(([id]) => id === choice.page)?.[1]} style</h3>
            {toggle("motion", "Animate")}
          </div>
          <div className="nt-grid nt-looks">
            {looks.map(([id, name]) => (
              <button
                key={id}
                type="button"
                className="nt-option"
                aria-pressed={choice.look === id}
                onClick={() => {
                  change({ look: id });
                }}
              >
                <span
                  aria-hidden="true"
                  className="nt-preview nt-style"
                  data-scene={choice.page}
                  data-look={id}
                />
                <span className="nt-name">{name}</span>
              </button>
            ))}
          </div>
          <div className="nt-header">
            {toggle("clock", "Show clock")}
            {toggle("date", "Show date")}
            <button
              className="nt-reset"
              type="button"
              onClick={() => {
                change({ ...defaults, imageId: choice.imageId });
              }}
            >
              Reset this scene
            </button>
          </div>
          <div className="nt-fields">
            {select("font", "Typeface", ["Modern", "Classic", "Mono"])}
            {select("position", "Position", ["Upper", "Center", "Lower"])}
            {select("format", "Time", ["Local", "12 hour", "24 hour"])}
            {select("dim", "Shade", ["Natural", "Soft", "Deep"])}
          </div>
        </>
      )}
      {(illustrated(choice.page) || choice.page === "chat") && (
        <>
          <div className="nt-header">
            <h3>Quote appearance</h3>
            {toggle("author", "Show author")}
            {toggle("quoteDate", "Show source date")}
            {toggle("quotePanel", "Contrast panel")}
          </div>
          <div className="nt-fields">
            {select("quoteFont", "Quote typeface", [
              "Match",
              "Modern",
              "Classic",
              "Mono",
            ])}
            {select("quoteSize", "Text size", [
              "Small",
              "Default",
              "Large",
              "Extra large",
            ])}
            {select("quoteStyle", "Emphasis", ["Regular", "Italic", "Bold"])}
            {select("quoteAlign", "Alignment", ["Left", "Center", "Right"])}
            {illustrated(choice.page) &&
              select("quotePlace", "Quote position", ["Top", "Bottom"])}
            {select("quote", "Quote", ["Daily", "Shuffle", "Off"])}
          </div>
        </>
      )}
      <p className="nt-foot">
        Use Chrome opens Chrome’s own page. Switch back in Options → New Tab.
      </p>
      <span role="status">{message}</span>
    </section>
  );
}
export function mountChooser(container: HTMLElement, apply: () => void) {
  createRoot(container).render(<PageChooser apply={apply} />);
}
