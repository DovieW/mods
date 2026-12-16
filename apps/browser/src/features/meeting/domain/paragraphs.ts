import type { Passage } from "../../../contracts/meeting";

export function paragraphs(parts: Passage[], focus: number) {
  const grouped: Passage[] = [];
  let last = -Infinity;
  for (const part of parts) {
    const current = grouped.at(-1);
    if (
      current?.kind === "speech" &&
      part.kind === "speech" &&
      part.seq !== focus &&
      part.at - last <= 9000 &&
      part.at - current.at < 26000 &&
      current.text.length + part.text.length < 480 &&
      !/[.!?。！？]["’”)]?$/u.test(current.text)
    ) {
      grouped[grouped.length - 1] = {
        ...current,
        text: current.text + " " + part.text,
      };
    } else grouped.push(part);
    last = part.at;
  }
  return grouped;
}
