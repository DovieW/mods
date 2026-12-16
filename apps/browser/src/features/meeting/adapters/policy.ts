import { batchRoute, routeSchema, verifyRoute, type Route } from "./desktop";
import { groqOrigin } from "../../../contracts/meeting-services";
import { retention } from "@doview/kol-speech";
import { connectLibrary } from "./kol";
export const workflows = {
  meeting: "Meetings",
  dictation: "Dictations",
  voice: "Voice messages",
  file: "Files",
};
export type Workflow = keyof typeof workflows;
export type Policy = {
  destination: "local" | "kol";
  audio: boolean;
  save: boolean;
  browserModel?: string | undefined;
  route?: Route | undefined;
};
const key = (profile: string) => "mods.transcription." + profile;
export type Policies = Record<Workflow, Policy> & { scope: string };
export async function policies(profile: string): Promise<Policies> {
  const id = key(profile);
  const data = (await chrome.storage.local.get(id))[id] as
    Partial<Policies> | undefined;
  function read(kind: Workflow): Policy {
    const saved = data?.[kind];
    return {
      browserModel: saved?.browserModel,
      route: saved?.route ? routeSchema.parse(saved.route) : undefined,
      destination: saved?.destination === "kol" ? "kol" : "local",
      audio: kind !== "meeting" && (saved?.audio ?? retention(kind).audio),
      save: kind === "meeting" || saved?.save !== false,
    };
  }
  return {
    scope: data?.scope ?? "",
    meeting: read("meeting"),
    voice: read("voice"),
    file: read("file"),
    dictation: read("dictation"),
  };
}
function update(
  profile: string,
  mutate: (data: Policies) => void | Promise<void>,
) {
  return navigator.locks.request(key(profile), async () => {
    const data = await policies(profile);
    await mutate(data);
    await chrome.storage.local.set({ [key(profile)]: data });
    return data;
  });
}

async function enableKol(data: Policies) {
  data.scope ||=
    crypto.randomUUID().replaceAll("-", "") +
    crypto.randomUUID().replaceAll("-", "");
  await connectLibrary(data.scope, async () => {});
}

export async function useDesktop(profile: string, route: Route) {
  const pinned = await verifyRoute(route);
  return update(profile, (data) => {
    for (const kind of Object.keys(workflows) as Workflow[]) {
      if (kind !== "meeting" && !batchRoute(pinned)) continue;
      data[kind].route = pinned;
      delete data[kind].browserModel;
    }
  });
}

export async function useKol(profile: string) {
  if (!(await chrome.permissions.request({ permissions: ["nativeMessaging"] })))
    throw Error("Allow native access to connect to Kol.");
  return update(profile, async (data) => {
    await enableKol(data);
    for (const kind of Object.keys(workflows) as Workflow[])
      if (data[kind].save) data[kind].destination = "kol";
  });
}

export async function configure(profile: string, kind: Workflow, next: Policy) {
  const origins = next.browserModel?.startsWith("whisper-") ? [groqOrigin] : [];
  const native = (next.save && next.destination === "kol") || next.route;
  if (
    (origins.length || native) &&
    !(await chrome.permissions.request({
      origins,
      permissions: native ? ["nativeMessaging"] : [],
    }))
  )
    throw Error(
      "Allow the requested access before changing transcription settings.",
    );
  return update(profile, async (data) => {
    if (
      next.save &&
      next.destination === "kol" &&
      data[kind].destination !== "kol"
    )
      await enableKol(data);
    data[kind] = next;
  });
}
