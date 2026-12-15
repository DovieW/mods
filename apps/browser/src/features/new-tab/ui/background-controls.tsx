import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createRoot } from "react-dom/client";
import { Checkbox } from "../../../ui/checkbox";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import {
  animationInterval,
  backgroundChoices,
  type BackgroundSettings,
} from "../domain/background";

type Patch = Partial<Record<keyof BackgroundSettings, unknown>>;
type Option = readonly [value: string, label: string];

function Choice({
  id,
  label,
  options,
  value,
  change,
  portal,
}: {
  id: string;
  label: string;
  options: readonly Option[];
  value: string;
  change: (value: string) => void;
  portal: HTMLElement;
}) {
  return (
    <div className="background-field">
      <label htmlFor={id}>{label}</label>
      <Select
        id={id}
        options={options}
        value={value}
        onValueChange={change}
        portalContainer={portal}
      />
    </div>
  );
}

function NumberField({
  id,
  label,
  value,
  min,
  max,
  step,
  change,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  change: (value: string) => void;
}) {
  return (
    <div className="background-field">
      <label htmlFor={id}>{label}</label>
      <Input
        key={value}
        id={id}
        type="number"
        defaultValue={value}
        min={min}
        max={max}
        step={step}
        onBlur={(event) => {
          const field = event.currentTarget;
          if (
            field.validity.valid &&
            field.value &&
            Number(field.value) !== value
          )
            change(field.value);
          else field.value = String(value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </div>
  );
}

function SpeedSlider({
  mode,
  value,
  change,
}: {
  mode: "wave" | "blink";
  value: number;
  change: (value: number) => void;
}) {
  const slider = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(value);
  useLayoutEffect(() => {
    setDraft(value);
  }, [value]);
  useLayoutEffect(() => {
    const input = slider.current;
    if (!input) return;
    // Let dragging update the readout, then apply the animation on release.
    const commit = () => {
      if (input.valueAsNumber !== value) change(input.valueAsNumber);
    };
    input.addEventListener("change", commit);
    return () => {
      input.removeEventListener("change", commit);
    };
  }, [change, value]);
  const seconds = Number((animationInterval(mode, draft) / 1000).toFixed(2));
  const timing =
    mode === "wave"
      ? `${seconds} s per sweep`
      : `${seconds} s between highlights`;
  return (
    <div className="background-speed">
      <div className="background-speed-label">
        <label htmlFor="background-speed">Speed</label>
        <span aria-hidden="true">{timing}</span>
      </div>
      <input
        ref={slider}
        id="background-speed"
        type="range"
        min={0}
        max={100}
        step={1}
        value={draft}
        aria-valuetext={timing}
        onInput={(event) => {
          setDraft(event.currentTarget.valueAsNumber);
        }}
      />
      <div className="background-speed-ends" aria-hidden="true">
        <span>Stupid slow</span>
        <span>Ridiculous</span>
      </div>
    </div>
  );
}

function BackgroundControls({
  settings,
  onChange,
  portal,
  onReady,
}: {
  settings: BackgroundSettings;
  onChange: (patch: Patch) => void;
  portal: HTMLElement;
  onReady: () => void;
}) {
  const [selectedView, setSelectedView] = useState<"appearance" | "motion">(
    "appearance",
  );
  const showMotion = settings.type === "logos";
  const view = showMotion ? selectedView : "appearance";
  useLayoutEffect(onReady, [onReady]);

  function changeView(event: KeyboardEvent<HTMLButtonElement>) {
    let next: typeof view;
    if (event.key === "Home") next = "appearance";
    else if (event.key === "End") next = "motion";
    else if (event.key === "ArrowRight" || event.key === "ArrowLeft")
      next = view === "appearance" ? "motion" : "appearance";
    else return;
    event.preventDefault();
    setSelectedView(next);
    document.getElementById(`background-tab-${next}`)?.focus();
  }

  function choose(field: keyof typeof backgroundChoices, label: string) {
    return (
      <Choice
        id={`background-${field}`}
        label={label}
        options={backgroundChoices[field]}
        value={settings[field]}
        change={(value) => {
          onChange({ [field]: value });
        }}
        portal={portal}
      />
    );
  }
  function toggle(
    field:
      | "repeat"
      | "logoHoverColor"
      | "logoLinks"
      | "rotateLogos"
      | "expandedLogos",
    label: string,
  ) {
    const id = `background-${field}`;
    return (
      <div className="background-field">
        <label htmlFor={id}>{label}</label>
        <Checkbox
          id={id}
          role="switch"
          checked={settings[field]}
          onCheckedChange={(value) => {
            onChange({ [field]: value === true });
          }}
        />
      </div>
    );
  }
  return (
    <>
      {showMotion && (
        <div
          className="background-tabs"
          role="tablist"
          aria-label="Background settings sections"
        >
          {(
            [
              ["appearance", "Appearance"],
              ["motion", "Motion"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              id={`background-tab-${id}`}
              type="button"
              role="tab"
              aria-selected={view === id}
              tabIndex={view === id ? 0 : -1}
              onClick={() => {
                setSelectedView(id);
              }}
              onKeyDown={changeView}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {view === "appearance" && (
        <div
          className="background-view"
          role={showMotion ? "tabpanel" : undefined}
          aria-labelledby={showMotion ? "background-tab-appearance" : undefined}
        >
          <fieldset className="background-section">
            <legend>Canvas</legend>
            <div className="background-grid background-grid--canvas">
              {choose("type", "Style")}
              {choose("color", "Background color")}
            </div>
          </fieldset>
          {settings.type === "logos" && (
            <fieldset className="background-section">
              <legend>Logos</legend>
              <div className="background-grid">
                {choose("logoSize", "Logo size")}
                {choose("logoSpacing", "Logo spacing")}
              </div>
              <div className="background-switches">
                {toggle("expandedLogos", "Use bigger list of companies")}
                {toggle("logoHoverColor", "Color on hover")}
                {toggle("logoLinks", "Open logo links")}
              </div>
            </fieldset>
          )}
          {settings.type === "dots" && (
            <fieldset className="background-section">
              <legend>Dots</legend>
              <div className="background-grid">
                {choose("dotSpacing", "Dot spacing")}
                {choose("dotContrast", "Dot contrast")}
              </div>
            </fieldset>
          )}
        </div>
      )}
      {view === "motion" && (
        <div
          className="background-view"
          role="tabpanel"
          aria-labelledby="background-tab-motion"
        >
          <fieldset className="background-section">
            <legend>Lineup</legend>
            {toggle("rotateLogos", "Rotate AI companies")}
            {settings.rotateLogos && choose("logoCadence", "Change lineup")}
          </fieldset>
          <fieldset className="background-section">
            <legend>Playback</legend>
            {choose("mode", "Animation")}
            {settings.mode !== "still" && (
              <SpeedSlider
                mode={settings.mode}
                value={settings.speed}
                change={(speed) => {
                  onChange({ speed });
                }}
              />
            )}
            <div className="background-grid">
              {settings.mode === "wave" && (
                <NumberField
                  id="background-width"
                  label="Wave width (%)"
                  value={settings.width}
                  min={8}
                  max={50}
                  step={1}
                  change={(value) => {
                    onChange({ width: value });
                  }}
                />
              )}
              {settings.mode !== "still" && settings.repeat && (
                <NumberField
                  id="background-restart"
                  label="Restart delay (s)"
                  value={settings.restart}
                  min={0}
                  max={20}
                  step={0.05}
                  change={(value) => {
                    onChange({ restart: value });
                  }}
                />
              )}
            </div>
            {settings.mode !== "still" && toggle("repeat", "Repeat")}
          </fieldset>
        </div>
      )}
    </>
  );
}

export function mountBackgroundControls(
  container: HTMLElement,
  portal: HTMLElement,
  onReady: () => void,
  onChange: (patch: Patch) => void,
) {
  const root = createRoot(container);
  return (settings: BackgroundSettings) => {
    root.render(
      <BackgroundControls
        settings={settings}
        onChange={onChange}
        portal={portal}
        onReady={onReady}
      />,
    );
  };
}
