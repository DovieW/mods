import { siteStyle } from "../domain/sites";
import type { Theme } from "../domain/theme";
import amazon from "../ui/amazon.css?raw";
import gmail from "../ui/gmail.css?raw";
import { applyDarkTheme } from "./lifecycle";

const sheets = { amazon, gmail };

function palette(t: Theme) {
  const dark = t.mode === 1;
  return `html:root {
  --bm-page: ${dark ? t.darkSchemeBackgroundColor : t.lightSchemeBackgroundColor};
  --bm-ink: ${dark ? t.darkSchemeTextColor : t.lightSchemeTextColor};
  --bm-panel: color-mix(in srgb,var(--bm-page),var(--bm-ink) 5%);
  --bm-hover: color-mix(in srgb,var(--bm-page),var(--bm-ink) 12%);
  --bm-line: color-mix(in srgb,var(--bm-page),var(--bm-ink) 23%);
  --bm-muted: color-mix(in srgb,var(--bm-page),var(--bm-ink) 75%);
  --bm-link: ${dark ? "#8ab4ff" : "#134e94"};
  --bm-selected: color-mix(in srgb,var(--bm-page),var(--bm-link) 24%);
  ${t.styleSystemControls ? "color-scheme:" + (dark ? "dark" : "light") + "!important;" : ""}
  ${t.scrollbarColor ? "scrollbar-color:" + (t.scrollbarColor === "auto" ? "var(--bm-line)" : t.scrollbarColor) + " var(--bm-page);" : ""}
}
html:root,html body {background-color:var(--bm-page)!important;color:var(--bm-ink)!important}
${t.selectionColor ? "::selection{background-color:" + (t.selectionColor === "auto" ? "var(--bm-selected)" : t.selectionColor) + "!important}" : ""}
${t.useFont && t.fontFamily ? "body,input,textarea {font-family:" + JSON.stringify(t.fontFamily) + "!important}" : ""}
${t.textStroke ? "body{-webkit-text-stroke-width:" + String(t.textStroke) + "px}" : ""}`;
}

export function applySiteDark() {
  const site = siteStyle(location.hostname);
  if (!site) return;
  return applyDarkTheme((theme, _signal, css) => {
    const sheet = new CSSStyleSheet({ media: "screen" });
    sheet.replaceSync(palette(theme) + sheets[site] + css);
    document.adoptedStyleSheets.push(sheet);
    return () => {
      const index = document.adoptedStyleSheets.indexOf(sheet);
      if (index >= 0) document.adoptedStyleSheets.splice(index, 1);
    };
  });
}
