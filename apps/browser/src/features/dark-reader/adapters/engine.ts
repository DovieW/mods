import { filterValue, type Theme } from "../domain/theme";
import { disable, enable, setFetchMethod } from "darkreader";
import { applyDarkTheme } from "./lifecycle";

function render(t: Theme, signal: AbortSignal) {
  if (t.engine === "dynamicTheme") {
    setFetchMethod((source) => {
      const url = URL.parse(source, location.href);
      if (
        signal.aborted ||
        !url ||
        url.origin !== location.origin ||
        url.username ||
        url.password
      )
        return Promise.reject(Error("Stylesheet is outside the current site."));
      return fetch(url, {
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      });
    });
    enable(t);
    return disable;
  }
  const sheet = document.createElement("style");
  sheet.className = "darkreader";
  sheet.textContent = `@media screen {
      html {background:white!important;filter:${filterValue(t)}!important}
      ${t.mode === 1 ? "img, video, canvas, iframe, picture > source, svg image, [data-browser-mods-notice] {filter:invert(1) hue-rotate(180deg)!important}" : ""}
      ${t.useFont && t.fontFamily ? "body,body * {font-family:" + JSON.stringify(t.fontFamily) + "!important}" : ""}
      ${t.textStroke ? "body {-webkit-text-stroke-width:" + String(t.textStroke) + "px}" : ""}
    }`;
  document.head.append(sheet);
  return () => {
    sheet.remove();
  };
}

export function applyAutomaticDarkReader() {
  return applyDarkTheme(render);
}
