import { useRuleRequest } from "../../../ui/use-rule-request";
import { useForm, useSelector } from "@tanstack/react-form";
import * as z from "zod/mini";
import { useEffect, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import { linkRulesOptions as port } from "../adapters/options";
import { BackgroundOpeningSettings } from "./background-settings";
import {
  defaultTabPlacement,
  groupModes,
  modes,
  normalizeDraft,
  pinModes,
  placements,
  sourcePattern,
  webUrl,
  type LinkRule,
  type LinkRuleDraft,
} from "../domain/rules";

const blank: LinkRuleDraft = {
  destination: "",
  subdomains: false,
  source: "",
  mode: "background",
  ...defaultTabPlacement,
};

const invalidRule =
  "Enter a destination domain such as example.com and an optional source such as github.com/notifications.";
const validDraft = z
  .object({
    destination: z.string(),
    subdomains: z.boolean(),
    source: z.string(),
    mode: z.literal(Object.keys(modes) as LinkRuleDraft["mode"][]),
    placement: z.literal(
      Object.keys(placements) as LinkRuleDraft["placement"][],
    ),
    pin: z.literal(Object.keys(pinModes) as LinkRuleDraft["pin"][]),
    group: z.literal(Object.keys(groupModes) as LinkRuleDraft["group"][]),
  })
  .check(z.refine((value) => !!normalizeDraft(value), invalidRule));

function displaySource(rule: LinkRuleDraft) {
  return rule.source.replace(/^\*:\/\//, "").replace(/\/$/, "");
}

export function LinkRulesSettings({
  request = "",
  newRuleUrl,
}: {
  request?: string;
  newRuleUrl?: string | undefined;
}) {
  const [state, setState] = useState<Awaited<ReturnType<typeof port.read>>>();
  const [editor, setEditor] = useState<{
    id: string | null;
  }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  const form = useForm({
    defaultValues: blank,
    validators: { onSubmit: validDraft },
    onSubmitInvalid: () => {
      setError(invalidRule);
    },
    onSubmit: async ({ value }) => {
      if (!editor) return;
      const rule = normalizeDraft(value);
      if (!rule) return;
      const { id } = editor;
      await run(async () => {
        const allowed =
          state?.grants.has(sourcePattern(rule)) ||
          (await port.requestAccess(rule).catch(() => false));
        await port.save(id, rule);
        setEditor(undefined);
        if (!allowed) setError("Rule saved. Allow site access to turn it on.");
      });
    },
  });
  const draft = useSelector(form.store, (value) => value.values);

  useEffect(() => {
    if (request === "create-rule-link") start();
  }, [request]);
  useRuleRequest(
    request,
    state?.rules,
    (rule, id) => {
      start(rule);
      setEditor({ id });
    },
    setError,
  );
  useEffect(() => {
    const source = newRuleUrl && webUrl(newRuleUrl)?.origin;
    if (source && !editor) {
      form.reset({ ...blank, source }, { keepDefaultValues: true });
      setEditor({ id: null });
    }
  }, [newRuleUrl, form]);

  useEffect(() => {
    let revision = 0;
    const load = () => {
      const expected = ++revision;
      void port.read().then(
        (value) => {
          if (expected === revision) setState(value);
        },
        () => {
          if (expected === revision)
            setError("Could not load link opening rules.");
        },
      );
    };
    const unwatch = port.watch(load);
    load();
    return () => {
      revision++;
      unwatch();
    };
  }, []);

  function start(rule?: LinkRule) {
    setError("");
    form.reset(rule ? { ...rule, source: displaySource(rule) } : blank, {
      keepDefaultValues: true,
    });
    setEditor({ id: rule?.id ?? null });
  }

  async function run(task: () => Promise<void>) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await task();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not update link opening rules.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <section
      id="link-opening-rules"
      tabIndex={-1}
      aria-label="Manage link opening rules"
    >
      {state && (
        <BackgroundOpeningSettings
          settings={state.background}
          grants={state.grants}
        />
      )}
      <p className="muted">
        Rules apply to ordinary link clicks. Ctrl-click and middle-click keep
        their usual behavior.
      </p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {state && (
        <>
          {state.rules.length === 0 && !editor && <p>No rules yet.</p>}
          {state.rules.length > 0 && (
            <ul className="link-rule-list" aria-label="Saved rules">
              {state.rules.map((rule) => {
                const allowed = state.grants.has(sourcePattern(rule));
                return (
                  <li className="custom-row link-rule-row" key={rule.id}>
                    <div>
                      <strong>{rule.destination}</strong>
                      {rule.subdomains && <small> with subdomains</small>}
                      <div>{modes[rule.mode]}</div>
                      {rule.mode !== "current" && (
                        <div>
                          <small>
                            {placements[rule.placement]} · {pinModes[rule.pin]}
                            {rule.pin !== "pinned" && rule.group !== "chrome"
                              ? ` · ${groupModes[rule.group]}`
                              : ""}
                          </small>
                        </div>
                      )}
                      <small>From {displaySource(rule) || "any website"}</small>
                    </div>
                    <div className="settings-actions link-rule-actions">
                      {!allowed && (
                        <button
                          disabled={pending}
                          onClick={() =>
                            void run(async () => {
                              if (!(await port.requestAccess(rule)))
                                setError(
                                  "Site access was declined. The rule is still off.",
                                );
                            })
                          }
                        >
                          Allow site access
                        </button>
                      )}
                      <button
                        disabled={pending}
                        aria-label={`Edit rule for ${rule.destination}`}
                        onClick={() => {
                          start(rule);
                        }}
                      >
                        Edit
                      </button>
                      <button
                        disabled={pending}
                        aria-label={`Remove rule for ${rule.destination}`}
                        onClick={() =>
                          void run(async () => {
                            await port.remove(rule.id);
                            if (editor?.id === rule.id) setEditor(undefined);
                          })
                        }
                      >
                        Remove
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {editor ? (
            <form
              id={
                request.startsWith("create-rule-") ||
                request.startsWith("edit-") ||
                request.startsWith("copy-")
                  ? request
                  : undefined
              }
              className="link-rule-editor"
              onSubmit={(event) => {
                event.preventDefault();
                void form.handleSubmit().catch(() => {
                  setError(invalidRule);
                });
              }}
            >
              <h3>{editor.id ? "Edit rule" : "Add a rule"}</h3>
              <label className="field">
                Destination domain
                <Input
                  autoFocus
                  required
                  maxLength={253}
                  disabled={pending}
                  placeholder="example.com"
                  value={draft.destination}
                  onInput={(event) => {
                    form.setFieldValue(
                      "destination",
                      event.currentTarget.value,
                    );
                  }}
                />
              </label>
              <label className="check">
                <Checkbox
                  disabled={pending}
                  checked={draft.subdomains}
                  onCheckedChange={(checked) => {
                    form.setFieldValue("subdomains", checked === true);
                  }}
                />
                Include destination subdomains
              </label>
              <label className="field">
                Clicked from
                <Input
                  maxLength={512}
                  disabled={pending}
                  placeholder="Any website"
                  value={draft.source}
                  onInput={(event) => {
                    form.setFieldValue("source", event.currentTarget.value);
                  }}
                  aria-describedby="link-rule-source-hint"
                />
                <small id="link-rule-source-hint">
                  Use a domain or URL prefix, such as github.com/notifications.
                  Leaving this blank requests access to all websites.
                </small>
              </label>
              <label className="field">
                Open in
                <Select
                  aria-label="Open in"
                  disabled={pending}
                  value={draft.mode}
                  options={Object.entries(modes)}
                  onValueChange={(value) => {
                    form.setFieldValue("mode", value as LinkRuleDraft["mode"]);
                  }}
                />
              </label>
              {draft.mode !== "current" && (
                <>
                  <label className="field">
                    Tab placement
                    <Select
                      aria-label="Tab placement"
                      disabled={pending}
                      value={draft.placement}
                      options={Object.entries(placements)}
                      onValueChange={(value) => {
                        form.setFieldValue(
                          "placement",
                          value as LinkRuleDraft["placement"],
                        );
                      }}
                      aria-describedby="link-rule-placement-hint"
                    />
                    <small id="link-rule-placement-hint">
                      Beginning and end refer to the pinned or unpinned section,
                      or the source group when selected. Pinned tabs open
                      outside groups.
                    </small>
                  </label>
                  <label className="field">
                    Pinning
                    <Select
                      aria-label="Pinning"
                      disabled={pending}
                      value={draft.pin}
                      options={Object.entries(pinModes)}
                      onValueChange={(value) => {
                        form.setFieldValue(
                          "pin",
                          value as LinkRuleDraft["pin"],
                        );
                      }}
                    />
                  </label>
                  {draft.pin !== "pinned" && (
                    <label className="field">
                      Tab group
                      <Select
                        aria-label="Tab group"
                        disabled={pending}
                        value={draft.group}
                        options={Object.entries(groupModes)}
                        onValueChange={(value) => {
                          form.setFieldValue(
                            "group",
                            value as LinkRuleDraft["group"],
                          );
                        }}
                      />
                    </label>
                  )}
                </>
              )}
              <div className="settings-actions">
                <button disabled={pending}>Save rule</button>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    setEditor(undefined);
                    setError("");
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <button
              disabled={pending}
              onClick={() => {
                start();
              }}
            >
              Add rule
            </button>
          )}
        </>
      )}
    </section>
  );
}
