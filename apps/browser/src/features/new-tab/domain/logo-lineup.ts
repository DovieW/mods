export function logoLineup(
  baseCount: number,
  extraCount: number,
  seed?: number,
) {
  if (seed === undefined) {
    const lineup: number[] = [];
    // Start with a new brand even on a viewport with only one visible logo.
    for (let i = 0; i < Math.max(baseCount, extraCount); i++) {
      if (i < extraCount) lineup.push(baseCount + i);
      if (i < baseCount) lineup.push(i);
    }
    return lineup;
  }

  const lineup = Array.from({ length: baseCount + extraCount }, (_, i) => i);
  let state = seed >>> 0;
  for (let i = lineup.length - 1; i > 0; i--) {
    // Deterministic Fisher–Yates for both tab seeds and shared calendar days.
    state = (state + 0x9e3779b9) >>> 0;
    let hash = Math.imul(state ^ (state >>> 16), 0x21f0aaad);
    hash = Math.imul(hash ^ (hash >>> 15), 0x735a2d97);
    const swap = ((hash ^ (hash >>> 15)) >>> 0) % (i + 1);
    [lineup[i], lineup[swap]] = [lineup[swap] ?? swap, lineup[i] ?? i];
  }
  return lineup;
}
