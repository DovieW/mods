export const meetingProtocol = 2;
export const meetingSampleRate = 24000;
export const meetingPcmFrame = meetingSampleRate / 5;

export function mergeOverlap(
  previous: string,
  current: string,
  overlapSeconds: number,
) {
  if (!overlapSeconds || !previous) return current;
  const words = (text: string) => [
    ...text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu),
  ];
  const before = words(previous);
  const after = words(current);
  // Require at least three matching words and avoid consuming an entire new turn.
  for (
    let count = Math.min(
      before.length,
      after.length - 1,
      Math.ceil(overlapSeconds * 5),
    );
    count >= 3;
    count--
  ) {
    if (
      before
        .slice(-count)
        .every(
          (word, index) =>
            word[0].toLowerCase() === after[index]?.[0].toLowerCase(),
        )
    ) {
      const next = after[count];
      if (next) return current.slice(next.index).trimStart();
    }
  }
  return current;
}
