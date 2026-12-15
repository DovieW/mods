import { ReorderList } from "./reorder-list";
import { useEffect, useRef, useState } from "react";
import { Content, Portal, Root, Trigger } from "@radix-ui/react-popover";
import { Command } from "cmdk";
import { Select } from "../../../ui/select";
import { ModIcon } from "../../../ui/mod-icon";
import {
  hasPopupPresentation,
  isContextualTool,
  isPopupTool,
  popupPresentation,
  popupTools,
  type PopupModes,
  type PopupTool,
} from "../domain/popup-tools";
import type { Preferences } from "../domain/preferences";
import { workflow, workflows, type Result } from "./model";
import { popupIcons } from "./mod-icons";
import { PopupMiniView } from "./popup-mini-view";
import { popupExamples } from "./popup-preview-data";
import { SettingsButtons } from "./settings-buttons";
import { WorkspaceBrand } from "./workspace-brand";

const modes = [
  ["compact", "Compact"],
  ["expanded", "Expanded"],
] as const;

export function PopupItems({
  actions,
  prefs,
  save,
  fail,
}: {
  actions: Result[];
  prefs: Preferences;
  save: (items: string[], modes: PopupModes) => Promise<void>;
  fail: (error: unknown) => void;
}) {
  const items = prefs.popupItems;
  const presentation = prefs.popupModes;
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [search, setSearch] = useState("");
  const [candidate, setCandidate] = useState<PopupTool>();
  const [kind, setKind] = useState<"all" | "views" | "shortcuts">("all");
  const [candidateMode, setCandidateMode] = useState<"compact" | "expanded">(
    "compact",
  );
  const writing = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open && !candidate) searchInput.current?.focus();
  }, [open, candidate]);
  const available = [
    ...actions
      .filter(({ id }) => id !== "open-palette")
      .map((action) => ({ ...action, section: workflow(action) })),
    ...Object.entries(popupTools).map(([id, { label }]) => ({
      id,
      label,
      icon: popupIcons[id as PopupTool],
      description: "",
      section: "Mini views",
    })),
  ].sort((a, b) => a.label.localeCompare(b.label));
  const groups =
    kind === "views"
      ? ["Mini views"]
      : kind === "shortcuts"
        ? [...workflows]
        : ["Mini views", ...workflows];
  const itemFor = (id: string) => available.find((item) => item.id === id);
  async function update(next: string[], settings = presentation) {
    if (writing.current) return false;
    writing.current = true;
    setPending(true);
    try {
      await save(next, settings);
      return true;
    } catch (error) {
      fail(error);
      return false;
    } finally {
      writing.current = false;
      setPending(false);
    }
  }
  function close() {
    setOpen(false);
    setCandidate(undefined);
    setSearch("");
  }
  function choose(id: string) {
    if (isPopupTool(id)) {
      setCandidate(id);
      setCandidateMode("compact");
    } else {
      close();
      void update([...items, id]);
    }
  }

  return (
    <section id="popup-items" tabIndex={-1} aria-label="Customize popup">
      <div className="popup-editor">
        <section
          className="popup-editor-layout"
          aria-labelledby="popup-editor-title"
        >
          <Root
            open={open}
            onOpenChange={(value) => {
              if (value) setOpen(value);
              else close();
            }}
          >
            <div className="popup-editor-heading">
              <h3 id="popup-editor-title">Popup items</h3>
              <Trigger
                className="popup-editor-add"
                type="button"
                disabled={
                  pending || available.every(({ id }) => items.includes(id))
                }
              >
                <span aria-hidden="true">+</span>
                Add an item
              </Trigger>
            </div>
            <Portal>
              <Content
                className="popup-item-picker"
                aria-label="Add a toolbar popup item"
                align="end"
                sideOffset={4}
                collisionPadding={8}
                onEscapeKeyDown={(event) => {
                  if (!candidate) return;
                  event.preventDefault();
                  setCandidate(undefined);
                }}
              >
                {candidate ? (
                  <div className="popup-candidate">
                    <h3>Preview {popupTools[candidate].label}</h3>
                    <p className="muted">
                      Sample only. Use these actions from the toolbar popup.
                    </p>
                    {hasPopupPresentation(candidate) && (
                      <div
                        className="popup-mini-actions popup-preview-size"
                        role="group"
                        aria-label="Start with details"
                      >
                        {modes.map(([value, label]) => (
                          <button
                            key={value}
                            type="button"
                            aria-pressed={candidateMode === value}
                            onClick={() => {
                              setCandidateMode(value);
                            }}
                          >
                            Start {label.toLowerCase()}
                          </button>
                        ))}
                      </div>
                    )}
                    <div inert>
                      <PopupMiniView
                        id={candidate}
                        data={popupExamples[candidate]}
                        mode={candidateMode}
                        style={prefs}
                        sample
                      />
                    </div>
                    <div className="popup-mini-actions">
                      <button
                        onClick={() => {
                          setCandidate(undefined);
                        }}
                      >
                        Back to items
                      </button>
                      <button
                        autoFocus
                        onClick={() => {
                          close();
                          void update([...items, candidate], {
                            ...presentation,
                            [candidate]: candidateMode,
                          });
                        }}
                      >
                        Add mini view
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div
                      className="popup-picker-types"
                      role="group"
                      aria-label="Item type"
                    >
                      {(
                        [
                          ["all", "All items"],
                          ["views", "Mini views"],
                          ["shortcuts", "Shortcut buttons"],
                        ] as const
                      ).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={kind === value}
                          onClick={() => {
                            setKind(value);
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <Command
                      label="Search popup items"
                      filter={(value, search, keywords) => {
                        const text = [value, ...(keywords ?? [])]
                          .join(" ")
                          .toLowerCase();
                        return Number(
                          search
                            .toLowerCase()
                            .trim()
                            .split(/\s+/)
                            .every((term) => text.includes(term)),
                        );
                      }}
                    >
                      <Command.Input
                        ref={searchInput}
                        placeholder="Search popup items…"
                        value={search}
                        onValueChange={setSearch}
                      />
                      <Command.List label="Available popup items">
                        <Command.Empty>No matching items.</Command.Empty>
                        {groups.map((section) => (
                          <Command.Group heading={section} key={section}>
                            {available
                              .filter(
                                (item) =>
                                  item.section === section &&
                                  !items.includes(item.id),
                              )
                              .map(({ id, label, description, icon }) => (
                                <Command.Item
                                  key={id}
                                  value={id}
                                  keywords={[label, section, description ?? ""]}
                                  onSelect={() => {
                                    choose(id);
                                  }}
                                >
                                  <span className="mod-label">
                                    <ModIcon name={icon} lazy />
                                    {label}
                                  </span>
                                </Command.Item>
                              ))}
                          </Command.Group>
                        ))}
                      </Command.List>
                    </Command>
                  </>
                )}
              </Content>
            </Portal>
          </Root>
          {!items.length && (
            <p className="popup-editor-empty muted">
              Add a mini view or shortcut to customize your popup.
            </p>
          )}
          <ReorderList
            items={items.map((id) => ({ id, label: itemFor(id)?.label ?? id }))}
            label="Popup item order"
            rowClass="popup-editor-row"
            disabled={pending}
            move={(id, index) => {
              const next = items.filter((item) => item !== id);
              next.splice(index, 0, id);
              return update(next);
            }}
            render={({ id, label }, { grip, arrows }) => {
              const item = itemFor(id);
              const legacyLink =
                (id === "tab-discarder" || id === "rdp-tools") &&
                presentation[id] === undefined;
              return (
                <>
                  <div className="popup-editor-item">
                    {grip}
                    <strong className="mod-label">
                      {item && <ModIcon name={item.icon} lazy />}
                      {label}
                    </strong>
                  </div>
                  {isPopupTool(id) && hasPopupPresentation(id) ? (
                    <Select
                      aria-label={`${label} presentation`}
                      value={
                        legacyLink
                          ? "link"
                          : popupPresentation(id, presentation)
                      }
                      options={
                        legacyLink
                          ? [["link", "Settings link"], ...modes]
                          : modes
                      }
                      disabled={pending}
                      onValueChange={(value) =>
                        void update(items, {
                          ...presentation,
                          [id]: value === "expanded" ? value : "compact",
                        })
                      }
                    />
                  ) : (
                    <span className="popup-editor-shortcut muted">
                      {isPopupTool(id) ? "Mini view" : "Shortcut"}
                    </span>
                  )}
                  <div className="popup-editor-controls">
                    {arrows}
                    <button
                      className="popup-editor-remove"
                      disabled={pending}
                      aria-label={`Remove ${label}`}
                      title={`Remove ${label}`}
                      onClick={() => {
                        const next = Object.fromEntries(
                          Object.entries(presentation).filter(
                            ([tool]) => tool !== id,
                          ),
                        );
                        void update(
                          items.filter((item) => item !== id),
                          next,
                        );
                      }}
                    >
                      <span aria-hidden="true">×</span>
                    </button>
                  </div>
                </>
              );
            }}
          />
        </section>

        <section className="popup-editor-preview" aria-label="Popup preview">
          <div className="popup-editor-heading">
            <h3>Popup preview</h3>
            <span className="muted">
              Sample preview · {prefs.popupWidth} px
            </span>
          </div>
          <div
            className="popup-editor-frame"
            style={{ width: prefs.popupWidth }}
            tabIndex={items.length ? 0 : undefined}
            aria-label="Scrollable popup sample"
          >
            <div inert>
              <header className="workspace-toolbar popup-toolbar">
                <WorkspaceBrand />
                <div className="popup-header-actions">
                  <button>Command palette</button>
                  <SettingsButtons />
                </div>
              </header>
              <div className="action-pane curated-popup">
                {!items.length && (
                  <p className="popup-editor-empty muted">No items yet</p>
                )}
                {items.map((id) => {
                  if (isPopupTool(id))
                    return (
                      <PopupMiniView
                        key={id}
                        id={id}
                        data={popupExamples[id]}
                        mode={popupPresentation(id, presentation)}
                        style={prefs}
                        legacy={presentation[id] === undefined}
                        sample
                      />
                    );
                  const item = itemFor(id);
                  return (
                    <button key={id} className="shortcut-item result">
                      <span className="mod-label">
                        {item && <ModIcon name={item.icon} />}
                        {item?.label ?? id}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          {items.some((id) => isPopupTool(id) && isContextualTool(id)) && (
            <p className="popup-editor-note muted">
              Site-specific views appear on matching pages.
            </p>
          )}
        </section>
      </div>
    </section>
  );
}
