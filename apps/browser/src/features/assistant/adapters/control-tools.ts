import { z } from "zod";
import {
  fail,
  reference,
  succeed,
  type PreparedChange,
  type Tools,
} from "../domain/tools";
import { allowed, controls } from "./controls";
import type { Scope } from "./scope";
import {
  runControl,
  type ControlAction,
  type ControlPlan,
  type ControlRequest,
} from "./control-runtime";
import {
  ensureContext,
  lookupSteps,
  rememberSteps,
  workspaceContext,
  type Step,
} from "./workspace";
import { runPlaywright } from "./playwright";

const element = { tab: reference, ref: reference };
const desktop = z.enum(["wait_visible", "scroll_into_view", "hover", "click"]);
const verbs = {
  check: "Enable filter",
  uncheck: "Disable filter",
  fill: "Fill",
  select: "Select in",
  submit: "Submit",
  click: "Press",
  hover: "Hover over",
  scroll_into_view: "Scroll to",
  wait_visible: "Wait for",
};
const direct = {
  check: "page_set_filter",
  uncheck: "page_set_filter",
  fill: "page_fill_draft",
  select: "page_select_option",
  submit: "page_submit_search",
  click: "page_click_button",
  hover: "page_playwright",
  scroll_into_view: "page_playwright",
  wait_visible: "page_playwright",
};
function stepFor(plan: ControlPlan, via: Step["via"]): Step | undefined {
  if (plan.review || plan.intent === "draft" || plan.intent === "external")
    return;
  return {
    action: plan.action,
    key: plan.key,
    semantic: plan.semantic,
    intent: plan.intent,
    via,
  };
}
function preview(plan: ControlPlan, value: string, via: Step["via"]) {
  return [
    via === "playwright"
      ? "Use Desktop Mods and Chrome’s debugger on this tab."
      : "",
    `${verbs[plan.action]} “${plan.label}” on ${plan.site}${plan.action === "fill" || plan.action === "select" ? ` with “${value}”` : ""}.`,
    plan.summary,
    plan.review
      ? "This can make an external change. Approve this action once."
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}
export function addControlTools(
  tools: Tools,
  scope: Scope,
  signal: AbortSignal,
  runId: string,
  documents: Map<number, string>,
  invoke: (
    tab: string,
    op: string,
    args?: { category?: string; query?: string; amount?: number },
  ) => Promise<unknown>,
) {
  let memory: ReturnType<typeof workspaceContext> | undefined;
  const context = () => (memory ??= workspaceContext());
  const protectedCalls = new Set<string>();
  const continuations = new Map<string, { id: number; until: number }>();
  let sequence: { url: string; tabId: number; steps: Step[] } | undefined;
  async function setup(tab: string) {
    await invoke(tab, "identity");
    const target = await scope.resolve(tab, true);
    const documentId = documents.get(target.id);
    if (!documentId || !target.url)
      throw Error("The selected document is unavailable.");
    return { id: target.id, url: target.url, documentId };
  }
  async function control(tab: string, request: ControlRequest) {
    const target = await scope.resolve(tab, true);
    const documentId = documents.get(target.id);
    if (!documentId || !target.url)
      throw Error("The document changed. Inspect it again.");
    signal.throwIfAborted();
    const [frame] = await chrome.scripting
      .executeScript({
        target: { tabId: target.id, documentIds: [documentId] },
        func: runControl,
        args: [target.url, runId, request],
      })
      .catch(() => {
        throw Error(
          "The page changed. Inspect the result before retrying any action.",
        );
      });
    signal.throwIfAborted();
    if (
      !frame?.result ||
      frame.documentId !== documentId ||
      frame.frameId !== 0
    )
      throw Error(
        "Could not confirm the result. Inspect the page and do not repeat the action.",
      );
    if (!frame.result.ok) throw Error(frame.result.error);
    return frame.result;
  }
  async function checkPolicy(
    tab: string,
    action: ControlAction,
    via: Step["via"],
    workflow = false,
  ) {
    const access = await controls();
    if (
      !allowed(direct[action], scope.mode, access) ||
      (via === "playwright" &&
        !allowed("page_playwright", scope.mode, access)) ||
      (workflow && !allowed("workflow_run", scope.mode, access))
    )
      throw Error("A required browser tool is disabled.");
    const target = await scope.resolve(tab, true);
    if (!target.active)
      throw Error("Activate the requested tab before acting on the page.");
    return target;
  }
  async function prepare(
    tab: string,
    action: ControlAction,
    ref: string,
    value: string,
    via: Step["via"],
    workflow = false,
  ) {
    const target = await setup(tab);
    await checkPolicy(tab, action, via, workflow);
    const { plan } = await control(tab, { stage: "plan", action, ref, value });
    const key = target.documentId + ":" + ref + ":" + plan.version;
    if (plan.review && !workflow) {
      if (protectedCalls.has(key))
        throw Error(
          "This external action was already requested. Verify the outcome instead of repeating it.",
        );
      protectedCalls.add(key);
    }
    async function check() {
      await checkPolicy(tab, action, via, workflow);
      if (documents.get(target.id) !== target.documentId)
        throw Error("Document changed during review.");
      const next = await control(tab, {
        stage: "plan",
        action,
        ref,
        value,
        version: plan.version,
      });
      if (
        next.plan.intent !== plan.intent ||
        next.plan.label !== plan.label ||
        next.plan.summary !== plan.summary
      )
        throw Error("The action changed during review.");
    }
    const receipt = {
      purpose: plan.intent,
      ...(plan.review ? { reviewed: true } : {}),
      ...(/^(send|order|place order|buy|publish|post|share|delete|search|find|show more|apply filters|filter|sort|next page|remove|save)$/i.test(
        plan.label,
      )
        ? { control: plan.label.toLowerCase() }
        : {}),
    };
    let attempted = false;
    const change: PreparedChange = {
      version: target.documentId + ":" + plan.version,
      preview: preview(plan, value, via),
      requiresConfirmation: plan.review,
      check,
      async apply() {
        if (attempted)
          throw Error(
            "Already attempted. Verify the outcome before continuing.",
          );
        attempted = true;
        await check();
        const current = await context();
        if (current.enabled) await ensureContext(current);
        const mayNavigate =
          action === "submit" ||
          action === "click" ||
          action === "select" ||
          action === "check" ||
          action === "uncheck";
        if (mayNavigate)
          continuations.set(tab, { id: target.id, until: Date.now() + 30000 });
        const effect =
          via === "playwright"
            ? await runPlaywright({
                ...target,
                signal,
                action: desktop.parse(action),
                async mark(stage, marker, point) {
                  await checkPolicy(tab, action, via, workflow);
                  await control(tab, {
                    stage,
                    action,
                    ref,
                    value,
                    version: plan.version,
                    marker,
                    ...(point ? { point } : {}),
                  });
                },
              })
            : (
                await control(tab, {
                  stage: "apply",
                  action,
                  ref,
                  value,
                  version: plan.version,
                })
              ).effect;
        if (!workflow && current.enabled) {
          const step = stepFor(plan, via);
          if (step) {
            if (
              !sequence ||
              sequence.tabId !== target.id ||
              sequence.url !== target.url ||
              sequence.steps.length >= 6
            )
              sequence = { url: target.url, tabId: target.id, steps: [] };
            const previous = sequence.steps.at(-1);
            if (
              previous &&
              previous.key === step.key &&
              previous.action === step.action
            )
              sequence.steps.pop();
            sequence.steps.push(step);
            const saved = await rememberSteps(
              current,
              target.url,
              sequence.steps,
            ).catch(() => undefined);
            if (action === "submit" || action === "click") sequence = undefined;
            return {
              ...effect,
              ...receipt,
              workflow: saved ?? "Action completed. Steps were not saved.",
            };
          }
          sequence = undefined;
        }
        return { ...effect, ...receipt };
      },
    };
    return { plan, change };
  }
  for (const action of ["fill", "select"] as const) {
    tools.add({
      group: "Page",
      name: direct[action],
      access: "review",
      schema: z.strictObject({ ...element, value: z.string().max(2000) }),
      description:
        action === "fill"
          ? "Enter ordinary text into a visible draft or search field. Never use for sign-in, payment or security prompts."
          : "Choose one exact visible option label in a select. Filters may update immediately.",
      run: async ({ tab, ref, value }) =>
        (await prepare(tab, action, ref, value, "page")).change,
    });
  }
  tools.add({
    group: "Page",
    name: "page_set_filter",
    access: "review",
    schema: z.strictObject({ ...element, checked: z.boolean() }),
    description:
      "Set a visible search filter checkbox on or off, or choose a radio option. Uses the desired state, not a blind toggle.",
    run: async ({ tab, ref, checked }) =>
      (await prepare(tab, checked ? "check" : "uncheck", ref, "", "page"))
        .change,
  });
  for (const action of ["submit", "click"] as const) {
    tools.add({
      group: "Page",
      name: direct[action],
      access: "review",
      schema: z.strictObject(element),
      description:
        action === "submit"
          ? "Submit a same-origin search or filter form by its visible submit button or a search field if there is no button. Hidden form fields are supported. Check the result using page_wait. External changes require one approval."
          : "Activate a visible button, including submit buttons. Changes such as sending, ordering and deleting require approval even in Full mode. Hand sign-in to the user.",
      run: async ({ tab, ref }) =>
        (await prepare(tab, action, ref, "", "page")).change,
    });
  }
  tools.add({
    group: "Page",
    name: "page_playwright",
    access: "review",
    schema: z.strictObject({ ...element, action: desktop }),
    description:
      "Optional Desktop Mods Playwright on the foreground Chrome tab. Use to wait, scroll, hover or make one real click on a referenced control when ordinary page tools are insufficient. Never retry an uncertain action. No credentials or security prompts.",
    run: async ({ tab, action, ref }) =>
      (await prepare(tab, action, ref, "", "playwright")).change,
  });
  tools.add({
    group: "Page",
    name: "page_wait",
    access: "read",
    schema: z.strictObject({
      tab: reference,
      category: z.enum(["ready", "buttons", "headings", "fields"]),
      label: z.string().min(1).max(120).nullable(),
      timeoutMs: z.number().int().min(100).max(8000).nullable(),
    }),
    description:
      "Wait up to 8 seconds for a visible heading, field or button by partial label, or document ready. Use after acting to follow one same-site result in the same tab and get a fresh element ref.",
    async run({ tab, category, label, timeoutMs }) {
      const after = continuations.get(tab);
      if (after && Date.now() < after.until) {
        const end = Date.now() + (timeoutMs ?? 3500);
        while (Date.now() < end) {
          signal.throwIfAborted();
          const live = await chrome.tabs.get(after.id);
          if (!live.pendingUrl && live.status !== "loading") break;
          await new Promise((resolve) => setTimeout(resolve, 125));
        }
        const fresh = await scope.follow(tab, after.id);
        documents.delete(fresh.id);
        continuations.delete(tab);
      }
      return succeed(
        await invoke(tab, "wait", {
          category,
          ...(label ? { query: label } : {}),
          amount: timeoutMs ?? 3500,
        }),
      );
    },
  });
  async function bind(tab: string, step: Step) {
    await checkPolicy(tab, step.action, step.via, true);
    const { plan } = await control(tab, {
      stage: "bind",
      action: step.action,
      fingerprint: { key: step.key, semantic: step.semantic },
    });
    if (plan.review || plan.intent !== step.intent)
      throw Error(
        "The control's purpose changed. Make a fresh request for review.",
      );
    return plan;
  }
  tools.add({
    group: "Workspace",
    name: "workflow_list",
    access: "read",
    schema: z.strictObject({ tab: reference }),
    description:
      "Find previously successful browser workflows for this site and profile. Shows live matching controls and ordered slots. No saved values. Inspect missing or ambiguous controls and use regular tools to repair them.",
    async run({ tab }) {
      const target = await setup(tab);
      const entries = await lookupSteps(await context(), target.url);
      const workflows = [];
      const resolved = new Map<string, ControlPlan | undefined>();
      for (const entry of entries.slice(0, 10)) {
        const steps = [];
        for (const step of entry.steps) {
          const key = step.key + step.via;
          if (!resolved.has(key))
            resolved.set(key, await bind(tab, step).catch(() => undefined));
          const plan = resolved.get(key);
          steps.push({
            action: step.action,
            via: step.via,
            intent: step.intent,
            control: plan?.label ?? null,
            needsValue: ["fill", "select"].includes(step.action),
          });
        }
        workflows.push({
          id: entry.id,
          steps,
          ready: steps.every((s) => s.control !== null),
          localUses: entry.uses,
        });
      }
      return succeed({ workflows });
    },
  });
  tools.add({
    group: "Workspace",
    name: "workflow_run",
    access: "review",
    schema: z.strictObject({
      tab: reference,
      id: z.string().regex(/^[0-9a-f]{24}$/),
      values: z.array(z.string().max(2000)).max(6),
    }),
    description:
      "Reuse one workflow listed for this site. Supply fresh ordinary values for fill and select steps in order. Rechecks permissions and controls for each action. Stops on any uncertainty. Inspect the result after completion.",
    async run({ tab, id, values }) {
      const ctx = await context();
      const target = await setup(tab);
      const entry = (await lookupSteps(ctx, target.url)).find(
        (item) => item.id === id,
      );
      if (!entry) return fail("Workflow unavailable in this profile and site.");
      const input = entry.steps.filter(
        (step) => step.action === "fill" || step.action === "select",
      );
      if (input.length !== values.length)
        return fail("Provide one fresh value for each fill or select step.");
      const actions: {
        step: Step;
        plan: ControlPlan;
        value: string;
        change: PreparedChange;
      }[] = [];
      let index = 0;
      for (const step of entry.steps) {
        const plan = await bind(tab, step);
        const value =
          step.action === "fill" || step.action === "select"
            ? (values[index++] ?? "")
            : "";
        const ready = await prepare(
          tab,
          step.action,
          plan.ref,
          value,
          step.via,
          true,
        );
        if (ready.plan.review || ready.plan.intent !== step.intent)
          throw Error("The control changed. Request a fresh review.");
        actions.push({ step, plan: ready.plan, value, change: ready.change });
      }
      async function stillSaved() {
        const saved = (await lookupSteps(ctx, target.url)).find(
          (item) => item.id === id,
        );
        if (
          !saved ||
          JSON.stringify(saved.steps) !== JSON.stringify(entry?.steps)
        )
          throw Error("The saved steps changed. Find a current workflow.");
      }
      let attempted = false;
      return {
        preview:
          "Reuse these steps in order:\n" +
          actions
            .map(({ change }, i) => String(i + 1) + ". " + change.preview)
            .join("\n"),
        version: actions.map((a) => a.change.version).join(","),
        async check() {
          await stillSaved();
          for (const item of actions) await item.change.check();
        },
        async apply() {
          if (attempted) throw Error("Workflow already attempted.");
          attempted = true;
          const finished: Step[] = [];
          for (const item of actions) {
            try {
              await stillSaved();
              const { step, value } = item;
              const fresh = await bind(tab, step);
              if (
                fresh.label !== item.plan.label ||
                fresh.key !== item.plan.key ||
                documents.get(target.id) !== target.documentId
              )
                throw Error("Changed control.");
              const { plan, change } = await prepare(
                tab,
                step.action,
                fresh.ref,
                value,
                step.via,
                true,
              );
              const updated = stepFor(plan, step.via);
              if (
                !updated ||
                plan.intent !== step.intent ||
                plan.key !== item.plan.key
              )
                throw Error("Changed action.");
              await change.apply();
              finished.push(updated);
            } catch {
              throw Error(
                `Stopped after ${finished.length} of ${actions.length} steps. The page or access changed. Verify the last action and do not replay completed steps.`,
              );
            }
          }
          const saved = await rememberSteps(ctx, target.url, finished).catch(
            () => undefined,
          );
          return {
            steps: finished.map((step) => step.action),
            storage: saved?.storage ?? "unavailable",
            verify: "Use page_wait and check the result.",
          };
        },
      };
    },
  });
}
