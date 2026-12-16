import type {
  MeetingRecord,
  MeetingState,
  Passage,
} from "../../../contracts/meeting";

const library = "mods.meetings.v1";

let connection: Promise<IDBDatabase> | undefined;
function db() {
  connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(library, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("meetings", { keyPath: "id" }).createIndex(
        "profile",
        "profile",
      );
      db.createObjectStore("passages", { keyPath: ["meeting", "seq"] });
      db.createObjectStore("files");
    };
    request.onerror = () => {
      connection = undefined;
      reject(Error("Cannot open the local Meetings library."));
    };
    request.onsuccess = () => {
      const value = request.result;
      value.onversionchange = () => {
        value.close();
        connection = undefined;
      };
      resolve(value);
    };
  });
  return connection;
}
function request<T>(op: EventTarget & { readonly result: unknown }) {
  return new Promise<T>((resolve, reject) => {
    op.addEventListener("success", () => {
      resolve(op.result as T);
    });
    op.addEventListener("error", () => {
      reject(Error("Meeting data is unavailable."));
    });
  });
}
async function transaction<T>(
  stores: string[],
  write: boolean,
  run: (tx: IDBTransaction) => Promise<T>,
) {
  const tx = (await db()).transaction(stores, write ? "readwrite" : "readonly");
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => {
      resolve();
    };
    tx.onabort = () => {
      reject(Error("Couldn’t save the Meeting. Check available disk space."));
    };
  });
  try {
    const result = await run(tx);
    await done;
    return result;
  } catch (err) {
    try {
      tx.abort();
    } catch {
      /* already aborted */
    }
    await done.catch(() => {});
    throw err;
  }
}
export function notify(id: string) {
  const bus = new BroadcastChannel(library);
  bus.postMessage(id);
  bus.close();
}
export function observeLibrary(update: (id: string) => void) {
  const bus = new BroadcastChannel(library);
  bus.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (typeof data === "string") update(data);
  };
  return () => {
    bus.close();
  };
}
async function get(tx: IDBTransaction, id: string, profile: string) {
  const item = await request<MeetingRecord | undefined>(
    tx.objectStore("meetings").get(id),
  );
  if (item?.profile !== profile)
    throw Error("Meeting unavailable in this profile.");
  return item;
}
export async function createRecord(
  state: MeetingState,
  profile: string,
  destination: "kol" | "local" = "local",
) {
  const { id, started, source, mode, notes, engine, failure } = state;
  const item = await transaction(["meetings", "passages"], true, async (tx) => {
    const table = tx.objectStore("meetings");
    const existing = await request<MeetingRecord | undefined>(table.get(id));
    if (existing) {
      if (existing.profile !== profile) throw Error("Meeting profile changed.");
      return existing;
    }
    const record: MeetingRecord = {
      id,
      profile,
      destination,
      started,
      source,
      mode,
      notes,
      engine,
      failure,
      title: "Meeting · " + new Date(started).toLocaleString(),
      groups: [],
      archived: false,
      count: 0,
      ...(state.phase === "complete" ? { ended: Date.now() } : {}),
    };
    for (const text of state.transcript.split("\n").filter(Boolean)) {
      const part: Passage = {
        meeting: id,
        seq: ++record.count,
        at: 0,
        kind: "speech",
        text,
      };
      tx.objectStore("passages").add(part);
    }
    table.add(record);
    return record;
  });
  notify(id);
  return item;
}
export function getRecord(id: string, profile: string) {
  return transaction(["meetings"], false, (tx) => get(tx, id, profile));
}
export function listMeetings(profile: string) {
  return transaction(["meetings"], false, async (tx) => {
    const items = await request<MeetingRecord[]>(
      tx.objectStore("meetings").index("profile").getAll(profile),
    );
    return items.sort((a, b) => b.started - a.started);
  });
}
export async function editRecord(
  id: string,
  profile: string,
  patch: Partial<
    Pick<
      MeetingRecord,
      | "title"
      | "groups"
      | "archived"
      | "ended"
      | "failure"
      | "notes"
      | "started"
    >
  >,
) {
  await transaction(["meetings"], true, async (tx) => {
    const current = await get(tx, id, profile);
    await request(
      tx.objectStore("meetings").put({
        ...current,
        ...patch,
        localVersion: (current.localVersion ?? 0) + 1,
      }),
    );
  });
  notify(id);
}
export async function appendPassage(
  id: string,
  profile: string,
  part: Pick<Passage, "at" | "text" | "kind">,
  blob?: Blob,
) {
  const seq = await transaction(
    ["meetings", "passages", "files"],
    true,
    async (tx) => {
      const current = await get(tx, id, profile);
      current.localVersion = (current.localVersion ?? 0) + 1;
      const entry: Passage = { ...part, meeting: id, seq: ++current.count };
      if (blob) {
        entry.size = blob.size;
        entry.file = crypto.randomUUID();
        tx.objectStore("files").add(blob, entry.file);
      }
      tx.objectStore("passages").add(entry);
      tx.objectStore("meetings").put(current);
      return entry.seq;
    },
  );
  notify(id);
  return seq;
}
function range(id: string, after = 0) {
  return IDBKeyRange.bound([id, after], [id, Number.MAX_SAFE_INTEGER], true);
}
export async function passages(
  id: string,
  profile: string,
  after = 0,
  limit?: number,
) {
  return transaction(["meetings", "passages"], false, async (tx) => {
    await get(tx, id, profile);
    return request<Passage[]>(
      tx.objectStore("passages").getAll(range(id, after), limit),
    );
  });
}
export async function readFile(id: string, profile: string, part: Passage) {
  return transaction(["meetings", "passages", "files"], false, async (tx) => {
    await get(tx, id, profile);
    const stored = await request<Passage | undefined>(
      tx.objectStore("passages").get([id, part.seq]),
    );
    if (!part.file || stored?.file !== part.file)
      throw Error("Capture no longer available.");
    return request<Blob>(tx.objectStore("files").get(part.file));
  });
}
export async function modifyPassage(
  id: string,
  profile: string,
  seq: number,
  text?: string,
) {
  await transaction(["meetings", "passages", "files"], true, async (tx) => {
    const current = await get(tx, id, profile);
    current.localVersion = (current.localVersion ?? 0) + 1;
    tx.objectStore("meetings").put(current);
    const table = tx.objectStore("passages");
    const part = await request<Passage | undefined>(table.get([id, seq]));
    if (!part) return;
    if (text !== undefined) table.put({ ...part, text });
    else {
      if (part.file) tx.objectStore("files").delete(part.file);
      table.delete([id, seq]);
    }
  });
  notify("reset:" + id);
}
export async function removeRecord(
  id: string,
  profile: string,
  version?: number,
) {
  await transaction(["meetings", "passages", "files"], true, async (tx) => {
    const item = await get(tx, id, profile);
    if (version !== undefined && (item.localVersion ?? 0) !== version)
      throw Error("Draft changed during upload. Review both copies.");
    if (!item.ended) throw Error("Stop the Meeting before deleting it.");
    const table = tx.objectStore("passages");
    for (const part of await request<Passage[]>(table.getAll(range(id))))
      if (part.file) tx.objectStore("files").delete(part.file);
    table.delete(range(id));
    tx.objectStore("meetings").delete(id);
  });
  notify("reset:" + id);
}

export async function hasRecord(id: string, profile: string) {
  const row = await transaction(["meetings"], false, (tx) =>
    request<MeetingRecord | undefined>(tx.objectStore("meetings").get(id)),
  );
  if (row && row.profile !== profile)
    throw Error("Meeting unavailable in this profile.");
  return !!row;
}

export async function insert(
  item: MeetingRecord,
  parts: Passage[],
  audio?: Blob,
) {
  await transaction(["meetings", "passages", "files"], true, async (tx) => {
    tx.objectStore("meetings").add(item);
    for (const part of parts) {
      if (part.file && audio) tx.objectStore("files").add(audio, part.file);
      tx.objectStore("passages").add(part);
    }
    await request(tx.objectStore("meetings").get(item.id));
  });
  notify(item.id);
}
