import type { Settings } from "../domain/pages";
import { quotes, quoteFor } from "../domain/quote";
export function quoteDisplay(
  line: HTMLElement,
  source: HTMLAnchorElement,
  credit: HTMLElement,
) {
  const shuffled = quotes[Math.floor(Math.random() * quotes.length)];
  return (choice: Settings, now: Date) => {
    const {
      quote,
      quoteAlign,
      quoteStyle,
      quoteSize,
      quotePlace,
      quotePanel,
      quoteFont,
    } = choice;
    line.hidden = quote === "Off";
    line.dataset.font = quoteFont === "Match" ? choice.font : quoteFont;
    line.dataset.size = quoteSize;
    line.dataset.align = quoteAlign;
    line.dataset.weight = quoteStyle;
    line.dataset.place = quotePlace;
    line.classList.toggle("nt-plate", quotePanel);
    const entry =
      (quote === "Shuffle" ? shuffled : quotes[Number(quote)]) ?? quoteFor(now);
    source.textContent = entry.text;
    source.href = entry.url;
    credit.textContent = [
      choice.author && entry.author,
      choice.quoteDate && entry.date,
    ]
      .filter(Boolean)
      .join(" · ");
    credit.hidden = !credit.textContent;
  };
}
