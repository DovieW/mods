function searchTerms(text: string) {
  return Array.from(
    text.slice(0, 500).matchAll(/"([^"]+)"|([^\s"]+)/g),
    ([, quoted, word]) => quoted ?? word ?? "",
  ).slice(0, 12);
}

export function literalMatchers(query: string) {
  return searchTerms(query).map(
    (term) => new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"),
  );
}

export type Excerpt = { offset: number; line: number; text: string };

export function excerpt(
  source: string,
  start: number,
  length: number,
): Excerpt {
  const offset = Math.max(0, Math.min(start, source.length));
  let line = 1;
  for (
    let index = source.indexOf("\n");
    index >= 0 && index < offset;
    index = source.indexOf("\n", index + 1)
  )
    line++;
  return { offset, line, text: source.slice(offset, offset + length) };
}

export function matchingExcerpt(source: string, terms: RegExp[]) {
  const [first, ...rest] = terms;
  if (!first) return undefined;
  const offset = source.search(first);
  if (offset < 0 || !rest.every((term) => term.test(source))) return undefined;
  return excerpt(source, offset - 60, 260);
}
