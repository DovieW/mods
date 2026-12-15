// Families and ordinal IDs belong in a private file outside the repository.
export function grade(
  { families, holdout, abstain, separate },
  { assignments: a, topics },
  items,
) {
  const valid = new Set(items.map((t) => t.id));
  const ids = [...families, ...holdout].flat();
  if (
    new Set(ids).size !== ids.length ||
    [...ids, ...abstain, ...separate.flat()].some((id) => !valid.has(id))
  )
    throw Error("Invalid rubric IDs");
  const match = (x, y) => a[x] >= 0 && a[x] === a[y];
  function score(groups) {
    const scores = groups.map((group) => {
      if (group.length < 2) throw Error("Family needs peers");
      return (
        group.reduce((sum, id) => {
          const predicted = ids.filter((k) => k !== id && match(id, k));
          const hits = predicted.filter((k) => group.includes(k)).length;
          return sum + (2 * hits) / (predicted.length + group.length - 1);
        }, 0) / group.length
      );
    });
    return +((100 * scores.reduce((x, y) => x + y, 0)) / scores.length).toFixed(
      2,
    );
  }
  return {
    labeled: ids.length,
    dev: score(families),
    holdout: score(holdout),
    assigned: items.filter((t) => a[t.id] >= 0).length,
    guesses: abstain.filter((id) => a[id] >= 0).length,
    merged: separate[0].flatMap((x) => separate[1].filter((y) => match(x, y)))
      .length,
    largest: Math.max(
      0,
      ...topics.map((_, i) => items.filter((t) => a[t.id] === i).length),
    ),
  };
}
