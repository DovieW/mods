import type { Mark } from "../../../contracts/full-page-messages";
import type { CropBox } from "../../../contracts/full-page-screenshot";

export type Point = { x: number; y: number };
export type Edit = { box: CropBox; marks: Mark[] };
export const handles = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
export function move(box: CropBox, dx: number, dy: number, bounds: CropBox) {
  return {
    ...box,
    x: Math.max(0, Math.min(bounds.width - box.width, box.x + dx)),
    y: Math.max(0, Math.min(bounds.height - box.height, box.y + dy)),
  };
}
export function dragCrop(
  box: CropBox,
  from: Point,
  to: Point,
  handle: string,
  bounds: CropBox,
): CropBox {
  if (handle === "move") return move(box, to.x - from.x, to.y - from.y, bounds);
  const a = handle
    ? {
        x: handle.includes("w") ? box.x + box.width : box.x,
        y: handle.includes("n") ? box.y + box.height : box.y,
      }
    : from;
  const b = {
    x: handle === "n" || handle === "s" ? box.x + box.width : to.x,
    y: handle === "w" || handle === "e" ? box.y + box.height : to.y,
  };
  return {
    x: Math.min(a.x, b.x, bounds.width - 1),
    y: Math.min(a.y, b.y, bounds.height - 1),
    width: Math.max(1, Math.abs(a.x - b.x)),
    height: Math.max(1, Math.abs(a.y - b.y)),
  };
}

// Shared geometry keeps the SVG preview and flattened PNG in agreement.
export function shape(mark: Mark) {
  const a = mark.points[0],
    b = mark.points.at(-1);
  if (!a || !b) throw Error("Missing endpoints");
  const { size, tool } = mark;
  const fill = tool === "highlight" || tool === "redact" || tool === "text";
  const color = tool === "redact" ? "#000000" : mark.color;
  const opacity = tool === "highlight" ? 0.4 : 1;
  let path = `M${a.x} ${a.y}`;
  if (tool === "pen")
    path +=
      "L" +
      mark.points
        .slice(1)
        .map((p) => `${p.x} ${p.y}`)
        .join(" ");
  else if (tool === "arrow") {
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const length = Math.min(5 * size, Math.hypot(b.x - a.x, b.y - a.y) * 0.5);
    path += `L${b.x} ${b.y}`;
    for (const delta of [-0.55, 0.55])
      path += `M${b.x} ${b.y}l${-length * Math.cos(angle + delta)} ${-length * Math.sin(angle + delta)}`;
  } else path += `H${b.x}V${b.y}H${a.x}Z`;
  return {
    path,
    fill,
    color,
    opacity,
    origin: a,
    fontSize: Math.max(14, size * 6),
  };
}
