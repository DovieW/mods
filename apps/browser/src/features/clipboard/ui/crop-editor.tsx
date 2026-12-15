import { ModIcon } from "../../../ui/mod-icon";
import { captureId } from "../../../contracts/full-page-messages";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  Copy,
  Download,
  RotateCcw,
  Crop,
  Pencil,
  Highlighter,
  MoveUpRight,
  Square,
  Type,
  SquareDashed,
  Undo2,
  Redo2,
  Move,
  Check,
} from "lucide-react";
import type { Mark } from "../../../contracts/full-page-messages";
import {
  dragCrop,
  handles,
  move,
  shape,
  type Edit,
  type Point,
} from "../domain/markup";
import { copyDimensions, fitsCanvas } from "../adapters/full-page-image";
import { copyCrop } from "../adapters/crop-copy";
import type { CropBox } from "../../../contracts/full-page-screenshot";
import { readCapture, type FullPageImage } from "../adapters/full-page-store";
import { screenshotAction } from "../adapters/full-page-ui";

type Preview = Pick<FullPageImage, "width" | "height"> & {
  tiles: { x: number; y: number; width: number; height: number; url: string }[];
};

const all = (image: Preview): CropBox => ({
  x: 0,
  y: 0,
  width: image.width,
  height: image.height,
});

function CropEditor({ id }: { id: string }) {
  const [image, setImage] = useState<Preview>();
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    let mounted = true;
    const urls: string[] = [];
    void readCapture(id).then(
      (capture) => {
        if (!mounted) return;
        if (!capture) {
          setFeedback("This screenshot expired.");
          return;
        }
        const preview: Preview = {
          width: capture.width,
          height: capture.height,
          tiles: capture.tiles.map(({ blob, ...tile }) => {
            const url = URL.createObjectURL(blob);
            urls.push(url);
            return { ...tile, url };
          }),
        };
        setImage(preview);
      },
      () => {
        if (mounted) setFeedback("Could not open this screenshot.");
      },
    );
    return () => {
      mounted = false;
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [id]);
  if (!image)
    return (
      <main style={{ padding: 22 }}>
        <h1>
          <span className="mod-label">
            <ModIcon name="screenshots" size={24} />
            Crop screenshot
          </span>
        </h1>
        <p role="status">{feedback || "Loading capture…"}</p>
      </main>
    );
  return <Editor id={id} image={image} />;
}

type Tool = Mark["tool"] | "crop";
const tools = [
  ["crop", "Crop", Crop],
  ["pen", "Pen", Pencil],
  ["highlight", "Highlight", Highlighter],
  ["arrow", "Arrow", MoveUpRight],
  ["rectangle", "Rectangle", Square],
  ["text", "Text", Type],
  ["redact", "Redact", SquareDashed],
] as const;

function Drawing({ mark }: { mark: Mark }) {
  const { path, fill, color, opacity, origin, fontSize } = shape(mark);
  return mark.tool === "text" ? (
    <text
      x={origin.x}
      y={origin.y}
      fill={color}
      fontFamily="sans-serif"
      fontWeight="bold"
      fontSize={fontSize}
    >
      {mark.text}
    </text>
  ) : (
    <path
      d={path}
      fill={fill ? color : "none"}
      stroke={fill ? "none" : color}
      strokeWidth={mark.size}
      opacity={opacity}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}
type Gesture = {
  initial: Edit;
  from: Point;
  handle: string;
  pointer: number;
  mark: Mark | undefined;
};
function Editor({ id, image }: { id: string; image: Preview }) {
  const bounds = all(image);
  const [edit, setEdit] = useState<Edit>({ box: bounds, marks: [] });
  const past = useRef<Edit[]>([]),
    future = useRef<Edit[]>([]);
  const gesture = useRef<Gesture | undefined>(undefined);
  const [tool, setTool] = useState<Tool>("crop");
  const [zoom, setZoom] = useState("width");
  const [color, setColor] = useState("#ff5555");
  const [size, setSize] = useState(4);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [copyPath, setCopyPath] = useState(false);
  const { box, marks } = edit;
  const cropped = box.width !== image.width || box.height !== image.height;
  const smaller = copyDimensions(box, true);
  const fits = fitsCanvas(box);
  const status =
    feedback ||
    (!fits
      ? "Too large for full-size PNG. Copy smaller or select a smaller area."
      : tool === "crop"
        ? "Drag to crop · Arrows to move · Esc to clear"
        : tool === "redact"
          ? "Drag to cover an area with solid black."
          : tool === "text"
            ? "Enter text below, then click to place."
            : "Drag on the image to draw.");
  function commit(next: Edit, prior = edit) {
    past.current = [...past.current.slice(-49), prior];
    future.current = [];
    setFeedback("");
    setEdit(next);
  }
  function history(redo: boolean) {
    if (gesture.current) return;
    const next = (redo ? future : past).current.pop();
    if (!next) return;
    (redo ? past : future).current.push(edit);
    setFeedback("");
    setEdit(next);
  }
  function clear() {
    if (gesture.current) {
      setEdit(gesture.current.initial);
      gesture.current = undefined;
    } else if (cropped) commit({ ...edit, box: bounds });
    setFeedback("");
  }
  function update(key: keyof CropBox, value: number) {
    if (!Number.isFinite(value)) return;
    const next = { ...box, [key]: Math.round(value) };
    next.x = Math.max(0, Math.min(next.x, image.width - 1));
    next.y = Math.max(0, Math.min(next.y, image.height - 1));
    next.width = Math.max(1, Math.min(next.width, image.width - next.x));
    next.height = Math.max(1, Math.min(next.height, image.height - next.y));
    commit({ ...edit, box: next });
  }
  async function send(action: string) {
    if (busy || gesture.current) return;
    if (!fits && (action === "save-crop" || action === "copy-crop")) {
      setFeedback("Select a smaller area or use Copy smaller.");
      return;
    }
    setBusy(true);
    setFeedback(action.startsWith("copy") ? "Copying…" : "Saving…");
    try {
      if (action === "copy-crop" || action === "copy-smaller") {
        setFeedback(await copyCrop(id, box, marks, action === "copy-smaller"));
      } else {
        const reply = await screenshotAction(
          id,
          action,
          action === "save-crop" ? box : undefined,
          action === "save-crop" ? marks : undefined,
        );
        setCopyPath(reply.copyPath ?? false);
        setFeedback(reply.status);
      }
    } catch {
      setFeedback("Could not export this selection. Try a smaller area.");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.isComposing || busy || e.defaultPrevented) return;
      if (e.key === "Escape") {
        e.preventDefault();
        clear();
        return;
      }
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.altKey ||
        gesture.current
      )
        return;
      const k = e.key.toLowerCase();
      if (e.metaKey || e.ctrlKey) {
        if (k === "z" || k === "y") history(e.shiftKey || k === "y");
        else if (k === "c" && !e.shiftKey) void send("copy-crop");
        else if (k === "s" && !e.shiftKey) void send("save-crop");
        else return;
      } else if (
        cropped &&
        ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)
      ) {
        const n = e.shiftKey ? 10 : 1;
        commit({
          ...edit,
          box: move(
            box,
            k === "arrowleft" ? -n : k === "arrowright" ? n : 0,
            k === "arrowup" ? -n : k === "arrowdown" ? n : 0,
            bounds,
          ),
        });
      } else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
    };
  });
  function position(e: PointerEvent<HTMLDivElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(
        0,
        Math.min(
          image.width,
          Math.round(((e.clientX - r.left) * image.width) / r.width),
        ),
      ),
      y: Math.max(
        0,
        Math.min(
          image.height,
          Math.round(((e.clientY - r.top) * image.height) / r.height),
        ),
      ),
    };
  }
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (busy || gesture.current || e.button !== 0) return;
    e.currentTarget.focus({ preventScroll: true });
    const from = position(e);
    if (tool !== "crop" && marks.length >= 128) {
      setFeedback("Markup limit reached. Undo an edit to add another.");
      return;
    }
    const handle =
      e.target instanceof HTMLElement ? (e.target.dataset.handle ?? "") : "";
    const mark: Mark | undefined =
      tool === "crop"
        ? undefined
        : {
            tool,
            color,
            size,
            text: tool === "text" ? text : "",
            points: [from, from],
          };
    if (mark?.tool === "text") {
      if (!text.trim()) {
        setFeedback("Type a label first, then click the image.");
        return;
      }
      commit({ box, marks: [...marks, mark] });
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = {
      initial: edit,
      from,
      handle,
      pointer: e.pointerId,
      mark,
    };
    setFeedback("");
  }
  function drag(e: PointerEvent<HTMLDivElement>, finish = false) {
    const g = gesture.current;
    if (!g || g.pointer !== e.pointerId) return;
    const to = position(e);
    let next: Edit;
    if (g.mark) {
      const points =
        g.mark.tool === "pen"
          ? [...g.mark.points.slice(0, 4095), to]
          : [g.from, to];
      g.mark = { ...g.mark, points };
      next = { box: g.initial.box, marks: [...g.initial.marks, g.mark] };
    } else
      next = {
        box: dragCrop(g.initial.box, g.from, to, g.handle, bounds),
        marks: g.initial.marks,
      };
    if (finish) {
      gesture.current = undefined;
      if (to.x === g.from.x && to.y === g.from.y && g.mark?.tool !== "pen") {
        setEdit(g.initial);
        return;
      }
      commit(next, g.initial);
    } else setEdit(next);
  }
  function geometry(rect: CropBox) {
    return {
      position: "absolute" as const,
      left: String((rect.x / image.width) * 100) + "%",
      top: String((rect.y / image.height) * 100) + "%",
      width: String((rect.width / image.width) * 100) + "%",
      height: String((rect.height / image.height) * 100) + "%",
    };
  }
  const dimensions = `${box.width} × ${box.height}`;
  return (
    <main
      className="crop-studio"
      style={{
        minWidth:
          zoom === "actual"
            ? `calc(${image.width}px + 2 * var(--gutter))`
            : "100%",
      }}
    >
      <header className="studio-top">
        <h1>
          <ModIcon name="screenshots" size={24} /> Crop screenshot
        </h1>
        <span className="muted">
          {image.width} × {image.height} px
        </span>
        <div className="studio-segment">
          {(
            [
              ["page", "Fit page"],
              ["width", "Fit width"],
              ["actual", "100%"],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              aria-pressed={zoom === mode}
              onClick={() => {
                setZoom(mode);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </header>
      <div className="studio-sheet">
        <div
          className="studio-image"
          aria-label="Screenshot preview"
          role="group"
          tabIndex={0}
          style={{
            width:
              zoom === "actual"
                ? image.width
                : zoom === "page"
                  ? `min(100%, ${image.width}px, calc(max(180px, 100dvh - 270px) * ${image.width / image.height}))`
                  : `min(100%, ${image.width}px)`,
            aspectRatio: `${image.width}/${image.height}`,
          }}
          onPointerDown={begin}
          onPointerMove={(e) => {
            drag(e);
          }}
          onPointerUp={(e) => {
            drag(e, true);
          }}
          onPointerCancel={() => {
            if (gesture.current) clear();
          }}
          onLostPointerCapture={() => {
            if (gesture.current) clear();
          }}
        >
          {image.tiles.map(({ url, ...tile }) => (
            <img
              key={url}
              alt=""
              loading="lazy"
              draggable={false}
              src={url}
              style={geometry(tile)}
            />
          ))}
          <svg
            aria-hidden="true"
            viewBox={`0 0 ${image.width} ${image.height}`}
            preserveAspectRatio="none"
          >
            {marks.map((mark, i) => (
              <Drawing key={i} mark={mark} />
            ))}
          </svg>
          {cropped && (
            <div className="studio-selection" style={geometry(box)}>
              {tool === "crop" && (
                <>
                  <span
                    data-handle="move"
                    className="studio-move"
                    title="Move selection"
                  >
                    <Move size={14} /> {dimensions}
                  </span>
                  {handles.map((h) => (
                    <span
                      key={h}
                      data-handle={h}
                      className="studio-handle"
                      style={{
                        left: h.includes("w")
                          ? 0
                          : h.includes("e")
                            ? "100%"
                            : "50%",
                        top: h.includes("n")
                          ? 0
                          : h.includes("s")
                            ? "100%"
                            : "50%",
                        cursor: h + "-resize",
                      }}
                    />
                  ))}
                </>
              )}
            </div>
          )}
        </div>
      </div>
      <footer className="studio-dock">
        <div className="studio-line">
          <div
            role="group"
            aria-label="Markup tools"
            className="studio-segment"
          >
            {tools.map(([name, label, Icon]) => (
              <button
                key={name}
                aria-label={label}
                title={label}
                disabled={busy}
                aria-pressed={tool === name}
                onClick={() => {
                  setTool(name);
                  setFeedback("");
                  if (name === "highlight") setColor("#ffda44");
                  else if (tool === "highlight") setColor("#ff5555");
                }}
              >
                <Icon size={18} />
              </button>
            ))}
          </div>
          <button
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
            disabled={busy || !past.current.length}
            onClick={() => {
              history(false);
            }}
          >
            <Undo2 size={17} />
          </button>
          <button
            title="Redo (Ctrl+Shift+Z)"
            aria-label="Redo"
            disabled={busy || !future.current.length}
            onClick={() => {
              history(true);
            }}
          >
            <Redo2 size={17} />
          </button>
          <span role="status">{status}</span>
        </div>
        <div className="studio-line">
          {tool === "crop" ? (
            <>
              {(["x", "y", "width", "height"] as const).map((key, i) => (
                <label key={key}>
                  {["Left", "Top", "Width", "Height"][i]}
                  <input
                    type="number"
                    min={i < 2 ? 0 : 1}
                    value={box[key]}
                    disabled={busy}
                    onChange={(e) => {
                      update(key, e.currentTarget.valueAsNumber);
                    }}
                  />
                </label>
              ))}
              <button
                title="Clear crop (Esc)"
                aria-label="Clear crop"
                disabled={busy || !cropped}
                onClick={clear}
              >
                <RotateCcw size={16} />
              </button>
            </>
          ) : (
            <>
              <strong>{tools.find((t) => t[0] === tool)?.[1]}</strong>
              {tool !== "redact" && (
                <input
                  type="color"
                  aria-label="Markup color"
                  value={color}
                  onChange={(e) => {
                    setColor(e.currentTarget.value);
                  }}
                />
              )}
              {tool === "text" && (
                <input
                  aria-label="Text label"
                  placeholder="Type a label"
                  value={text}
                  maxLength={200}
                  onChange={(e) => {
                    setText(e.currentTarget.value);
                  }}
                />
              )}
              {tool !== "redact" && tool !== "highlight" && (
                <label>
                  Size
                  <input
                    type="range"
                    min={1}
                    max={20}
                    value={size}
                    onChange={(e) => {
                      setSize(Number(e.currentTarget.value));
                    }}
                  />
                </label>
              )}
              <span className="muted">{dimensions} px</span>
            </>
          )}
          <div className="studio-exports">
            {copyPath && (
              <button disabled={busy} onClick={() => void send("copy-path")}>
                Copy saved path
              </button>
            )}
            {!marks.length && (
              <button
                title="Save full screenshot PDF (original)"
                aria-label="Save full screenshot PDF"
                disabled={busy}
                onClick={() => void send("screenshot-pdf")}
              >
                Original PDF
              </button>
            )}
            <button
              title="Save PNG (Ctrl+S)"
              disabled={busy || !fits}
              onClick={() => void send("save-crop")}
            >
              <Download size={15} /> Save PNG
            </button>
            <button
              disabled={busy || box.width * box.height === 1}
              onClick={() => void send("copy-smaller")}
            >
              Copy smaller{" "}
              <small>
                {smaller.width} × {smaller.height}
              </small>
            </button>
            <button
              className="studio-primary"
              title="Copy crop (Ctrl+C)"
              disabled={busy || !fits}
              onClick={() => void send("copy-crop")}
            >
              {feedback.startsWith("Crop copied.") ? (
                <Check size={16} />
              ) : (
                <Copy size={16} />
              )}{" "}
              Copy crop
            </button>
          </div>
        </div>
      </footer>
    </main>
  );
}
export function mountCropEditor() {
  const app = document.getElementById("app");
  const id = captureId.safeParse(location.hash.slice(1));
  if (!app) return;
  const root = createRoot(app);
  root.render(
    id.success ? (
      <CropEditor id={id.data} />
    ) : (
      <main style={{ padding: 22 }}>
        <h1>
          <span className="mod-label">
            <ModIcon name="screenshots" size={24} />
            Crop screenshot
          </span>
        </h1>
        <p role="status">No screenshot selected.</p>
        <p>
          Capture a full page, then choose Open crop editor from the screenshot
          actions.
        </p>
      </main>
    ),
  );
  window.addEventListener(
    "pagehide",
    () => {
      root.unmount();
    },
    { once: true },
  );
}
