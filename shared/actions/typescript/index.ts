// Runtime-independent v1. The application owns grants, resource resolution and effects.
export type Scalar = string | boolean | number;
export type Values = Record<string, Scalar>;
export type Platform = "android" | "desktop" | "browser" | "obsidian";
export type Spec = {
  id: string;
  platform: string;
  title: string;
  owner: string;
  inputs: Record<string, string>;
  outputs: Record<string, string>;
  requires: string[];
  contexts: string[];
  interaction: string;
  retryable: boolean;
};
export type Reference = { result: string };
type Parameters = Record<string, Scalar | Reference>;
export type Step =
  | {
      action: string;
      parameters?: Parameters;
      retries?: number;
      timeoutMs?: number;
      saveAs?: string;
      onError?: "continue" | "stop";
    }
  | { call: string; parameters?: Parameters }
  | { delayMs: number }
  | { if: { result: string; equals: Scalar }; then: Step[]; else?: Step[] };
export type Routine = {
  version: 1;
  id: string;
  name: string;
  description?: string;
  inputs?: Record<string, string>;
  platform: Platform;
  steps: Step[];
};
export type Entry = { action: string; code: string; ms: number };
export type Report = {
  id: string;
  source: string;
  code: string;
  ms: number;
  steps: Entry[];
};
export type Invoke = (
  spec: Spec,
  parameters: Values,
  signal: AbortSignal,
) => Promise<Values>;
export class ActionFailure extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}
function requireValid(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
function fields(
  obj: unknown,
  required: string[],
  optional: string[] = [],
): asserts obj is Record<string, unknown> {
  requireValid(
    obj &&
      typeof obj === "object" &&
      !Array.isArray(obj) &&
      required.every((k) => Object.hasOwn(obj, k)) &&
      Object.keys(obj).every(
        (k) => required.includes(k) || optional.includes(k),
      ),
    "Missing or unexpected fields",
  );
}
function name(v: unknown): v is string {
  return typeof v === "string" && /^[a-z][a-z0-9-]{0,62}$/.test(v);
}
function integer(v: unknown, min: number, max: number): v is number {
  return (
    typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max
  );
}
export const resources = ["device", "app", "group", "url", "vault", "note"];
function literal(value: unknown, kind: string | undefined) {
  switch (kind) {
    case "bool":
      return typeof value === "boolean";
    case "percent":
      return integer(value, 0, 100);
    case "minutes":
      return integer(value, 1, 1440);
    case "seconds":
      return integer(value, 1, 86400);
    default:
      return !!kind && resources.includes(kind) && name(value);
  }
}
function validateParams(
  params: unknown,
  kinds: Record<string, string>,
  scope: Map<string, string>,
) {
  fields(params, Object.keys(kinds));
  for (const [key, kind] of Object.entries(kinds)) {
    const v = params[key];
    if (typeof v === "object") {
      fields(v, ["result"]);
      requireValid(
        typeof v.result === "string" && scope.get(v.result) === kind,
        "Invalid result reference",
      );
    } else requireValid(literal(v, kind), "Expected " + kind);
  }
}
function checkHeader(
  item: unknown,
  platform: Platform,
): asserts item is Routine {
  fields(
    item,
    ["version", "platform", "id", "name", "steps"],
    ["inputs", "description"],
  );
  requireValid(
    item.version === 1 && item.platform === platform && name(item.id),
    "Invalid routine identity",
  );
  for (const prop of ["name", "description"]) {
    if (!Object.hasOwn(item, prop)) continue;
    const v = item[prop];
    requireValid(
      typeof v === "string" &&
        v.trim() &&
        Array.from(v).length <= (prop === "name" ? 80 : 240) &&
        !/[\p{C}\p{Zl}\p{Zp}]/u.test(v),
      "Invalid " + prop,
    );
  }
  if ("inputs" in item) {
    const inputs = item.inputs;
    requireValid(
      inputs &&
        typeof inputs === "object" &&
        !Array.isArray(inputs) &&
        Object.entries(inputs).every(
          ([k, v]) =>
            name(k) &&
            typeof v === "string" &&
            [...resources, "bool", "minutes", "percent", "seconds"].includes(v),
        ),
      "Invalid inputs",
    );
  }
}

function get<T>(map: Map<string, T>, id: unknown): T {
  const found = typeof id === "string" ? map.get(id) : undefined;
  if (found === undefined) throw new Error("Unknown action or routine");
  return found;
}
function inputScope(item: Routine) {
  return new Map(
    Object.entries(item.inputs ?? {}).map(([k, v]) => ["input." + k, v]),
  );
}

export function library(
  platform: Platform,
  catalog: readonly Spec[],
  raw: unknown,
) {
  const actions = new Map(
    structuredClone(catalog.filter((a) => a.platform === platform)).map((a) => [
      a.id,
      a,
    ]),
  );
  const routines = new Map<string, Routine>();
  requireValid(
    Array.isArray(raw) && raw.length <= 100,
    "Invalid routine count",
  );
  for (const value of structuredClone(raw) as unknown[]) {
    checkHeader(value, platform);
    requireValid(!routines.has(value.id), "Duplicate routine");
    routines.set(value.id, value);
  }
  type Line = { depth: number; title: string; step?: Step };
  function preview(id: string) {
    const lines: Line[] = [];
    let budget = 100;
    function visit(
      steps: unknown,
      scope: Map<string, string>,
      stack: string[],
      depth: number,
    ) {
      requireValid(
        depth <= 8 &&
          Array.isArray(steps) &&
          steps.length > 0 &&
          steps.length <= 100,
        "Invalid steps or nesting",
      );
      for (const item of steps as unknown[]) {
        requireValid(
          --budget >= 0 && item && typeof item === "object",
          "Invalid or excessive steps",
        );
        if ("delayMs" in item) {
          fields(item, ["delayMs"]);
          requireValid(integer(item.delayMs, 1, 15000), "Invalid delay");
          lines.push({ depth, title: "Wait " + item.delayMs + " ms" });
        } else if ("if" in item) {
          fields(item, ["if", "then"], ["else"]);
          fields(item.if, ["result", "equals"]);
          const condition = item.if;
          requireValid(
            typeof condition.result === "string" &&
              literal(condition.equals, scope.get(condition.result)),
            "Invalid condition",
          );
          lines.push({
            depth,
            title: "If " + condition.result + " = " + String(condition.equals),
          });
          visit(
            (item as Record<string, unknown>).then,
            new Map(scope),
            stack,
            depth + 1,
          );
          if ("else" in item) {
            lines.push({ depth, title: "Otherwise" });
            visit(item.else, new Map(scope), stack, depth + 1);
          }
        } else if ("call" in item) {
          fields(item, ["call"], ["parameters"]);
          const child = get(routines, item.call);
          requireValid(!stack.includes(child.id), "Recursive routine");
          validateParams(
            "parameters" in item ? item.parameters : {},
            child.inputs ?? {},
            scope,
          );
          lines.push({ depth, title: child.name, step: item as Step });
          visit(
            child.steps,
            inputScope(child),
            [...stack, child.id],
            depth + 1,
          );
        } else {
          fields(
            item,
            ["action"],
            ["parameters", "timeoutMs", "retries", "onError", "saveAs"],
          );
          const spec = get(actions, item.action);
          requireValid(
            (!("timeoutMs" in item) || integer(item.timeoutMs, 100, 25000)) &&
              (!("retries" in item) ||
                integer(item.retries, 0, spec.retryable ? 2 : 0)) &&
              (!("onError" in item) ||
                item.onError === "stop" ||
                item.onError === "continue"),
            "Invalid action options",
          );
          validateParams(
            "parameters" in item ? item.parameters : {},
            spec.inputs,
            scope,
          );
          if ("saveAs" in item) {
            const alias = item.saveAs;
            requireValid(
              name(alias) && alias !== "input" && !scope.has(alias + ".ok"),
              "Invalid result name",
            );
            scope.set(alias + ".ok", "bool");
            for (const [k, v] of Object.entries(spec.outputs))
              scope.set(alias + "." + k, v);
          }
          lines.push({ depth, title: spec.title, step: item as Step });
        }
      }
    }
    const root = get(routines, id);
    visit(root.steps, inputScope(root), [id], 1);
    return structuredClone(lines);
  }
  for (const id of routines.keys()) preview(id);
  async function run(
    id: string,
    invoke: Invoke,
    options: { signal?: AbortSignal; inputs?: Values; context?: string } = {},
  ): Promise<Report> {
    const item = get(routines, id);
    const inputs = options.inputs ?? {};
    validateParams(inputs, item.inputs ?? {}, new Map());
    const events: Entry[] = [];
    const started = performance.now();
    const signal = options.signal ?? new AbortController().signal;
    const source = options.context ?? "manual";
    async function walk(
      steps: Step[],
      env: Map<string, Scalar>,
    ): Promise<void> {
      function value(v: Scalar | Reference): Scalar {
        if (typeof v !== "object") return v;
        const resolved = env.get(v.result);
        if (resolved === undefined) throw new ActionFailure("missing-result");
        return resolved;
      }
      for (const step of steps) {
        if (signal.aborted) throw new ActionFailure("cancelled");
        if ("if" in step) {
          await walk(
            value(step.if) === step.if.equals ? step.then : (step.else ?? []),
            new Map(env),
          );
          continue;
        }
        if ("delayMs" in step) {
          await delay(step.delayMs, signal);
          continue;
        }
        const params = Object.fromEntries(
          Object.entries(step.parameters ?? {}).map(([k, v]) => [k, value(v)]),
        );
        if ("call" in step) {
          await walk(get(routines, step.call).steps, argumentsFor(params));
          continue;
        }
        const spec = get(actions, step.action);
        const event = { action: step.action, code: "failed", ms: 0 };
        events.push(event);
        const begin = performance.now();
        try {
          if (!spec.contexts.includes(source))
            throw new ActionFailure("not-allowed");
          const result = await bounded(
            signal,
            step.timeoutMs ?? 15000,
            async (abort) => {
              for (let i = 0; ; i++) {
                try {
                  return await invoke(
                    structuredClone(spec),
                    { ...params },
                    abort,
                  );
                } catch (error) {
                  if (!(
                    error instanceof ActionFailure &&
                    error.code === "retryable" &&
                    i < (step.retries ?? 0)
                  ))
                    throw error;
                  await delay(300, abort);
                }
              }
            },
          );
          try {
            validateParams(result, spec.outputs, new Map());
          } catch {
            throw new ActionFailure("invalid-result");
          }
          event.code = "ok";
          if (step.saveAs)
            for (const [k, v] of Object.entries(result))
              env.set(step.saveAs + "." + k, v);
        } catch (error) {
          event.code = code(error);
          if (
            ["cancelled", "timeout", "not-allowed"].includes(event.code) ||
            step.onError !== "continue"
          )
            throw error;
        } finally {
          event.ms = Math.round(performance.now() - begin);
          if (step.saveAs) env.set(step.saveAs + ".ok", event.code === "ok");
        }
      }
    }
    let outcome: string;
    try {
      await walk(item.steps, argumentsFor(inputs));
      outcome = events.some((e) => e.code !== "ok") ? "partial" : "ok";
    } catch (error) {
      outcome = code(error);
    }
    return {
      id,
      source,
      steps: events,
      code: outcome,
      ms: Math.round(performance.now() - started),
    };
  }
  return { preview, run, list: () => structuredClone([...routines.values()]) };
}

function argumentsFor(values: Values) {
  return new Map(Object.entries(values).map(([k, v]) => ["input." + k, v]));
}
function code(e: unknown) {
  return e instanceof ActionFailure && name(e.code) && e.code !== "ok"
    ? e.code
    : "failed";
}
function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    function stop() {
      clearTimeout(timer);
      reject(new ActionFailure("cancelled"));
    }
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
}
async function bounded<T>(
  signal: AbortSignal,
  timeout: number,
  job: (abort: AbortSignal) => Promise<T>,
) {
  if (signal.aborted) throw new ActionFailure("cancelled");
  const child = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: () => void = () => {};
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        function end(reason: string) {
          reject(new ActionFailure(reason));
          child.abort();
        }
        cancel = () => end("cancelled");
        timer = setTimeout(() => end("timeout"), timeout);
        signal.addEventListener("abort", cancel, { once: true });
      }),
      job(child.signal),
    ]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

export type Publication = {
  publisher: string;
  revision: number;
  routines: Routine[];
};
export type LocalLibrary = {
  managed?: Publication;
  local: Routine[];
  disabled: string[];
  history: (Report & { at: number })[];
};

export function emptyLibrary(): LocalLibrary {
  return { local: [], disabled: [], history: [] };
}

function bytes(value: unknown) {
  requireValid(typeof value === "string", "Missing base64");
  const decoded = atob(value);
  requireValid(btoa(decoded) === value, "Invalid base64");
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

/** Inspecting a candidate never enrolls a publisher. Confirm its fingerprint on first use. */
export async function inspectPublication(
  raw: string,
  platform: Platform,
  catalog: readonly Spec[],
  previous?: Publication,
) {
  requireValid(raw.length <= 384 * 1024, "Bundle too large");
  const envelope: unknown = JSON.parse(raw);
  fields(envelope, ["publicKey", "payload", "signature"]);
  const key = bytes(envelope.publicKey);
  requireValid(key.length >= 256 && key.length <= 1024, "Invalid public key");
  const fingerprint = new Uint8Array(
    await crypto.subtle.digest("SHA-256", key),
  );
  const publisher = Array.from(fingerprint, (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
  requireValid(
    !previous || previous.publisher === publisher,
    "Different publisher",
  );
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const rsa = await crypto.subtle.importKey("spki", key, algorithm, false, [
    "verify",
  ]);
  const modulus = (rsa.algorithm as RsaHashedKeyAlgorithm).modulusLength;
  requireValid(modulus >= 2048 && modulus <= 4096, "Invalid key size");
  const payload = bytes(envelope.payload);
  requireValid(
    payload.length <= 256 * 1024 &&
      (await crypto.subtle.verify(
        algorithm,
        rsa,
        bytes(envelope.signature),
        payload,
      )),
    "Invalid signature",
  );
  const record: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(payload),
  );
  fields(record, ["version", "platform", "revision", "routines"]);
  requireValid(
    record.version === 1 && record.platform === platform,
    "Incompatible bundle",
  );
  requireValid(
    integer(record.revision, 1, Number.MAX_SAFE_INTEGER) &&
      typeof record.revision === "number" &&
      (!previous || record.revision >= previous.revision),
    "Older revision",
  );
  const routines = library(platform, catalog, record.routines).list();
  requireValid(
    !previous ||
      record.revision !== previous.revision ||
      JSON.stringify(previous.routines) === JSON.stringify(routines),
    "Revision changed",
  );
  return {
    publisher,
    revision: record.revision,
    routines,
  } satisfies Publication;
}

export function localLibrary(
  platform: Platform,
  catalog: readonly Spec[],
  data: LocalLibrary,
  examples: readonly Routine[] = [],
) {
  const declared = [...(data.managed?.routines ?? []), ...data.local];
  const book = library(platform, catalog, [
    ...declared,
    ...examples.filter((r) => !declared.some((it) => it.id === r.id)),
  ]);
  const enabled = (id: string) =>
    !data.disabled.includes(id) &&
    book
      .preview(id)
      .every(
        ({ step }) =>
          !step || !("call" in step) || !data.disabled.includes(step.call),
      );
  return { ...book, enabled };
}

export function recent(data: LocalLibrary, report: Report) {
  return [{ ...report, at: Date.now() }, ...data.history].slice(0, 200);
}

export function describeStep(line: {
  title: string;
  depth: number;
  step?: Step;
}) {
  const params =
    line.step && "parameters" in line.step ? line.step.parameters : undefined;
  const details = Object.entries(params ?? {}).map(
    ([k, v]) => k + " = " + (typeof v === "object" ? v.result : String(v)),
  );
  return "  ".repeat(line.depth - 1) + [line.title, ...details].join(" · ");
}
