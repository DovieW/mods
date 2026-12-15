import { Checkbox } from "../../../ui/checkbox";
import { defaults, filterValue, type Theme } from "../domain/theme";
import "./editor.css";

export function Check({
  label,
  value,
  set,
}: {
  label: string;
  value: boolean;
  set: (x: boolean) => void;
}) {
  return (
    <label className="check">
      <Checkbox
        checked={value}
        onCheckedChange={(v) => {
          set(v === true);
        }}
      />
      {label}
    </label>
  );
}
const ranges = [
  ["brightness", "Brightness"],
  ["contrast", "Contrast"],
  ["sepia", "Sepia"],
  ["grayscale", "Grayscale"],
  ["textStroke", "Text stroke"],
] as const;
export function ThemeEditor({
  value: t,
  change,
}: {
  value: Theme;
  change: (value: Theme) => void;
}) {
  function patch(p: Partial<Theme>) {
    change({ ...t, ...p });
  }
  const dark = t.mode === 1,
    dynamic = t.engine === "dynamicTheme";
  const bg = dark ? "darkSchemeBackgroundColor" : "lightSchemeBackgroundColor",
    fg = dark ? "darkSchemeTextColor" : "lightSchemeTextColor";
  return (
    <>
      <div className="shade-grid">
        <label>
          Engine
          <select
            value={t.engine}
            onChange={(e) => {
              patch({ engine: e.currentTarget.value });
            }}
          >
            <option value="dynamicTheme">Dynamic</option>
            <option value="cssFilter">CSS Filter</option>
          </select>
        </label>
        <label>
          Mode
          <select
            value={String(t.mode)}
            onChange={(e) => {
              patch({ mode: e.currentTarget.value === "1" ? 1 : 0 });
            }}
          >
            <option value="1">Dark</option>
            <option value="0">Light</option>
          </select>
        </label>
      </div>
      <p className="muted">
        {dynamic
          ? "Recolor page elements individually. Best for most sites."
          : "Filter the entire page and compensate for inverted photos and videos. Some background images may look different."}
      </p>
      <div
        className="shade-sample"
        style={{
          backgroundColor: dynamic ? t[bg] : "#ffffff",
          color: dynamic ? t[fg] : "#181a1b",
          filter: filterValue(dynamic ? { ...t, mode: 0 } : t),
          fontFamily: t.useFont ? t.fontFamily : undefined,
          WebkitTextStrokeWidth: String(t.textStroke) + "px",
        }}
      >
        <strong>Reading preview</strong> <span> Aa 123</span>
        <div>Check the contrast and warmth of this sample.</div>
      </div>
      <div className="shade-grid">
        {ranges.map(([key, label]) => (
          <label key={key}>
            {label} · {t[key]}
            {key === "textStroke" ? " px" : "%"}
            <input
              type="range"
              aria-label={label}
              min={0}
              max={
                key === "textStroke"
                  ? 1
                  : key === "contrast" || key === "brightness"
                    ? 200
                    : 100
              }
              step={key === "textStroke" ? 0.1 : 1}
              value={t[key]}
              onInput={(e) => {
                patch({ [key]: Number(e.currentTarget.value) });
              }}
            />
          </label>
        ))}
        {dynamic &&
          [bg, fg].map((key) => (
            <label key={key}>
              {key === bg ? "Background" : "Text"}
              <input
                type="color"
                value={key === bg ? t[bg] : t[fg]}
                onInput={(e) => {
                  patch({ [key]: e.currentTarget.value });
                }}
              />
            </label>
          ))}
      </div>
      <Check
        label="Use a custom font"
        value={t.useFont}
        set={(useFont) => {
          patch({ useFont });
        }}
      />
      {t.useFont && (
        <label>
          Font family
          <input
            maxLength={90}
            value={t.fontFamily}
            onChange={(e) => {
              patch({ fontFamily: e.currentTarget.value });
            }}
          />
        </label>
      )}
      {dynamic && (
        <>
          <Check
            label="Style form controls"
            value={t.styleSystemControls}
            set={(styleSystemControls) => {
              patch({ styleSystemControls });
            }}
          />
          <div className="shade-grid">
            {(["scrollbarColor", "selectionColor"] as const).map((key) => (
              <div key={key}>
                <label>
                  {key === "scrollbarColor" ? "Scrollbar" : "Text selection"}
                  <select
                    value={t[key].startsWith("#") ? "custom" : t[key]}
                    onChange={(e) => {
                      patch({
                        [key]:
                          e.currentTarget.value === "custom"
                            ? "#58a6ff"
                            : e.currentTarget.value,
                      });
                    }}
                  >
                    <option value="auto">Automatic</option>
                    <option value="">Keep original</option>
                    <option value="custom">Custom color</option>
                  </select>
                </label>
                {t[key].startsWith("#") && (
                  <input
                    type="color"
                    aria-label={
                      key === "scrollbarColor"
                        ? "Scrollbar color"
                        : "Selection color"
                    }
                    value={t[key]}
                    onInput={(e) => {
                      patch({ [key]: e.currentTarget.value });
                    }}
                  />
                )}
              </div>
            ))}
          </div>
        </>
      )}
      <button
        type="button"
        onClick={() => {
          change(defaults);
        }}
      >
        Reset appearance
      </button>
    </>
  );
}
