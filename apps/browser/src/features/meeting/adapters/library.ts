import {
  voiceNoteFormats,
  type VoiceNoteFormat,
} from "../../../contracts/voice-notes";
import type {
  MeetingRecord,
  MeetingState,
  Passage,
} from "../../../contracts/meeting";
import * as local from "./local";
import {
  connectLibrary,
  fetchDoc,
  fetchFile,
  listRemote,
  store,
  type Document,
} from "./kol";
import { policies, type Workflow, type Policy } from "./policy";
export { observeLibrary } from "./local";

export async function createRecord(state: MeetingState, profile: string) {
  const destination =
    state.phase === "complete"
      ? "local"
      : (await policies(profile)).meeting.destination;
  return local.createRecord(state, profile, destination);
}
export async function deliver(id: string, profile: string) {
  const record = await local.getRecord(id, profile);
  if (!record.ended || record.destination !== "kol") return;
  const { scope } = await policies(profile);
  const parts = await local.passages(id, profile);
  await connectLibrary(scope, (send) =>
    store(send, { record, parts }, (p) => local.readFile(id, profile, p)),
  );
  await local.removeRecord(id, profile, record.localVersion ?? 0);
}
export async function openInKol(item: MeetingRecord) {
  const { scope } = await policies(item.profile);
  await connectLibrary(scope, (send) => send({ action: "open", id: item.id }));
}
export async function saveTranscript(
  kind: Exclude<Workflow, "meeting">,
  profile: string,
  policy: Policy,
  text: string,
  audio: Blob,
  title: string,
  audioFormat: VoiceNoteFormat = "webm",
) {
  if (!policy.save || !text.trim()) return;
  const id = crypto.randomUUID(),
    now = Date.now();
  const parts: Passage[] = [
    { meeting: id, at: 0, seq: 1, kind: "speech", text },
  ];
  if (policy.audio)
    parts.push({
      meeting: id,
      at: 0,
      seq: 2,
      kind: "audio",
      file: crypto.randomUUID(),
      size: audio.size,
      audioFormat,
      text: "Original audio",
    });
  const record: MeetingRecord = {
    id,
    workflow: kind,
    source: "microphone",
    profile,
    title: title.slice(0, 300),
    started: now,
    ended: now,
    count: parts.length,
    archived: false,
    groups: [],
    destination: policy.destination,
  };
  await local.insert(
    record,
    parts,
    policy.audio
      ? audio.slice(0, audio.size, voiceNoteFormats[audioFormat])
      : undefined,
  );
  if (policy.destination === "kol") await deliver(id, profile);
  return id;
}
export async function savedVoiceText(
  id: string,
  profile: string,
  policy: Policy,
) {
  if (policy.destination === "local" && !(await local.hasRecord(id, profile)))
    return;
  const record = await getRecord(id, profile).catch((e: unknown) => {
    if (e instanceof Error && e.message === "Transcript was deleted.") return;
    throw e;
  });
  if (record?.workflow !== "voice") return;
  return (await passages(id, profile)).find((p) => p.kind === "speech")?.text;
}
export async function listMeetings(
  profile: string,
  offline?: (e: unknown) => void,
) {
  const localItems = await local.listMeetings(profile);
  const { scope } = await policies(profile);
  if (!scope) return localItems;
  try {
    const rows = await connectLibrary(scope, (send) =>
      listRemote(send, profile),
    );
    const items = new Map(rows.map((r) => [r.id, r]));
    for (const r of localItems) items.set(r.id, r);
    return [...items.values()].sort((a, b) => b.started - a.started);
  } catch (e) {
    offline?.(e);
    return localItems;
  }
}
const revisions = new Map<string, number>();
export async function getRecord(id: string, profile: string) {
  if (await local.hasRecord(id, profile)) return local.getRecord(id, profile);
  const { scope } = await policies(profile);
  const { record } = await connectLibrary(scope, (send) =>
    fetchDoc(send, id, profile),
  );
  if (record.revision) revisions.set(id, record.revision);
  return record;
}
async function change(
  id: string,
  profile: string,
  edit: (doc: Document) => void,
) {
  const { scope } = await policies(profile);
  await connectLibrary(scope, async (send) => {
    const doc = await fetchDoc(send, id, profile);
    if (revisions.has(id) && revisions.get(id) !== doc.record.revision)
      throw Error("Transcript changed in Kol. Reopen it before editing.");
    edit(doc);
    revisions.set(id, await store(send, doc));
  });
  local.notify("reset:" + id);
}
export async function editRecord(
  id: string,
  profile: string,
  patch: Parameters<typeof local.editRecord>[2],
) {
  if (await local.hasRecord(id, profile)) {
    await local.editRecord(id, profile, patch);
    if (patch.ended) await deliver(id, profile);
  } else
    await change(id, profile, (doc) => {
      Object.assign(doc.record, patch);
    });
}
export async function appendPassage(
  id: string,
  profile: string,
  part: Parameters<typeof local.appendPassage>[2],
  blob?: Blob,
) {
  if (await local.hasRecord(id, profile))
    return local.appendPassage(id, profile, part, blob);
  if (blob) throw Error("Add captures during a live Meeting.");
  let seq = 0;
  await change(id, profile, (doc) => {
    seq = ++doc.record.count;
    doc.parts.push({ ...part, meeting: id, seq });
  });
  return seq;
}
export async function passages(
  id: string,
  profile: string,
  after = 0,
  limit?: number,
) {
  if (await local.hasRecord(id, profile))
    return local.passages(id, profile, after, limit);
  const { scope } = await policies(profile);
  const doc = await connectLibrary(scope, (send) =>
    fetchDoc(send, id, profile),
  );
  return doc.parts.filter((p) => p.seq > after).slice(0, limit);
}
export async function readFile(id: string, profile: string, part: Passage) {
  if (await local.hasRecord(id, profile))
    return local.readFile(id, profile, part);
  const { scope } = await policies(profile);
  return connectLibrary(scope, (send) => fetchFile(send, id, part));
}
export async function modifyPassage(
  id: string,
  profile: string,
  seq: number,
  text?: string,
) {
  if (await local.hasRecord(id, profile))
    return local.modifyPassage(id, profile, seq, text);
  await change(id, profile, (doc) => {
    const part = doc.parts.find((p) => p.seq === seq);
    if (!part) throw Error("Passage no longer available.");
    if (text === undefined) doc.parts = doc.parts.filter((p) => p.seq !== seq);
    else part.text = text;
  });
}
export async function removeRecord(id: string, profile: string) {
  if (await local.hasRecord(id, profile))
    return local.removeRecord(id, profile);
  const { scope } = await policies(profile);
  await connectLibrary(scope, async (send) => {
    const revision =
      revisions.get(id) ?? (await fetchDoc(send, id, profile)).record.revision;
    await send({ action: "delete", id, revision });
  });
  revisions.delete(id);
  local.notify("reset:" + id);
}
export async function searchLibrary(
  items: MeetingRecord[],
  query: string,
  signal: AbortSignal,
) {
  const q = query.trim().toLowerCase();
  type Hit = Pick<Passage, "seq" | "text">;
  const matches = new Map<string, Hit | undefined>();
  const remote = items.find((item) => item.revision);
  if (remote && q) {
    const { scope } = await policies(remote.profile);
    await connectLibrary(scope, async (send) => {
      for (let offset = 0; ; offset += 20) {
        signal.throwIfAborted();
        const result = await send({ action: "search", offset, query: q });
        if (
          !Array.isArray(result.matches) ||
          typeof result.count !== "number" ||
          result.count > 20
        )
          throw Error("Unable to search the Kol library.");
        for (const entry of result.matches as Array<
          Partial<Hit> & { id: string }
        >)
          matches.set(
            entry.id,
            entry.seq && entry.text
              ? { seq: entry.seq, text: entry.text }
              : undefined,
          );
        if (result.count < 20) break;
      }
    });
  }
  for (const item of items) {
    signal.throwIfAborted();
    if (
      [item.title, ...item.groups, JSON.stringify(item.notes ?? "")].some(
        (text) => text.toLowerCase().includes(q),
      )
    ) {
      matches.set(item.id, undefined);
      continue;
    }
    if (item.revision) continue;
    for (let seq = 0; seq < item.count;) {
      signal.throwIfAborted();
      const batch = await passages(item.id, item.profile, seq, 256);
      const hit = batch.find((p) => p.text.toLowerCase().includes(q));
      if (hit) {
        matches.set(item.id, hit);
        break;
      }
      if (batch.length < 256) break;
      seq = batch.at(-1)?.seq ?? item.count;
    }
  }
  return matches;
}
