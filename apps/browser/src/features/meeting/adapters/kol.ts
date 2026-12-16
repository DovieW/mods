import type { MeetingRecord, Passage } from "../../../contracts/meeting";

type Message = Record<string, unknown>;
type Send = (data: Message) => Promise<Message>;
export type Document = { record: MeetingRecord; parts: Passage[] };
const size = 144 * 1024;
const max = 128 * 1024 * 1024;
const missing =
  "Kol library unavailable. Check the connection and installed Kol version.";
async function hash(data: ArrayBuffer) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", data)),
    (n) => n.toString(16).padStart(2, "0"),
  ).join("");
}

export async function connectLibrary<T>(
  scope: string,
  run: (send: Send) => Promise<T>,
) {
  if (
    !scope ||
    !(await chrome.permissions.contains({ permissions: ["nativeMessaging"] }))
  )
    throw Error(missing);
  const port = chrome.runtime.connectNative("app.kol.meetings");
  let pending: ReturnType<typeof Promise.withResolvers<Message>> | undefined;
  let closed = false;
  port.onDisconnect.addListener(() => {
    const disconnected = chrome.runtime.lastError;
    closed = true;
    pending?.reject(
      Error(disconnected ? missing : "Kol closed the connection."),
    );
  });
  port.onMessage.addListener((reply: Message | null) => {
    if (reply?.ok === true) pending?.resolve(reply);
    else
      pending?.reject(
        Error(
          reply?.code === "conflict"
            ? "Transcript changed in Kol. Reopen it before editing."
            : reply?.code === "missing"
              ? "Transcript was deleted."
              : missing,
        ),
      );
  });
  async function send(request: Message) {
    if (closed || pending) throw Error(missing);
    const reply = (pending = Promise.withResolvers<Message>());
    const timeout = setTimeout(() => {
      reply.reject(Error(missing));
    }, 20000);
    try {
      port.postMessage(request);
      return await reply.promise;
    } finally {
      clearTimeout(timeout);
      pending = undefined;
    }
  }
  try {
    if ((await send({ action: "library", protocol: 2, scope })).protocol !== 2)
      throw Error(missing);
    return await run(send);
  } finally {
    port.disconnect();
  }
}

async function upload(
  send: Send,
  id: string,
  buffer: ArrayBuffer,
  file?: string,
  mime?: string,
) {
  const sha = await hash(buffer);
  await send({ action: "begin", id, file, mime, sha, size: buffer.byteLength });
  const data = new Uint8Array(buffer);
  for (let i = 0; i < data.length; i += size) {
    const block = data.subarray(i, i + size);
    let raw = "";
    for (let j = 0; j < block.length; j += 8192)
      raw += String.fromCharCode(...block.subarray(j, j + 8192));
    const ack = await send({ action: "chunk", offset: i, data: btoa(raw) });
    if (ack.offset !== i + block.length) throw Error("Incomplete upload.");
  }
  return sha;
}
async function download(send: Send, id: string, file?: string) {
  const {
    size: len,
    sha,
    revision,
    mime,
  } = await send({ action: "get", id, file });
  if (
    typeof len !== "number" ||
    !Number.isSafeInteger(len) ||
    len < 1 ||
    len > max ||
    typeof revision !== "number"
  )
    throw Error(missing);
  const data = new Uint8Array(len);
  for (let i = 0; i < len;) {
    const reply = await send({ action: "read" });
    if (typeof reply.data !== "string" || !reply.data.length)
      throw Error(missing);
    const block = Uint8Array.from(atob(reply.data), (c) => c.charCodeAt(0));
    data.set(block, i);
    i += block.length;
  }
  if ((await hash(data.buffer)) !== sha) throw Error("Incomplete download.");
  return { data, revision, mime };
}

export async function store(
  send: Send,
  doc: Document,
  read?: (p: Passage) => Promise<Blob>,
) {
  const { revision = 0, ...record } = doc.record;
  delete record.localVersion;
  delete record.destination;
  const sha = await upload(
    send,
    record.id,
    new TextEncoder().encode(JSON.stringify({ record, parts: doc.parts }))
      .buffer,
  );
  if (read)
    for (const p of doc.parts)
      if (p.file) {
        const blob = await read(p);
        await upload(
          send,
          record.id,
          await blob.arrayBuffer(),
          p.file,
          blob.type,
        );
      }
  const result = await send({ action: "commit", id: record.id, revision });
  if (result.sha !== sha || typeof result.revision !== "number")
    throw Error("Couldn’t verify the Kol copy.");
  return result.revision;
}

export async function fetchDoc(send: Send, id: string, profile: string) {
  const { data, revision } = await download(send, id);
  const doc = JSON.parse(new TextDecoder().decode(data)) as Document;
  if (
    doc.record.id !== id ||
    doc.record.profile !== profile ||
    !Array.isArray(doc.parts) ||
    doc.parts.some((p) => p.meeting !== id)
  )
    throw Error(missing);
  doc.record.revision = revision;
  doc.record.destination = "kol";
  return doc;
}
export async function fetchFile(send: Send, id: string, part: Passage) {
  if (!part.file) throw Error(missing);
  const { data, mime } = await download(send, id, part.file);
  if (
    typeof mime !== "string" ||
    !/^(audio|video|image)\/[\w.+-]+(;[\w=., -]+)?$/.test(mime) ||
    part.size !== data.length
  )
    throw Error(missing);
  return new Blob([data.buffer], { type: mime });
}
export async function listRemote(send: Send, profile: string) {
  const list: MeetingRecord[] = [];
  for (let offset = 0; ; offset += 20) {
    const { items } = await send({ action: "list", offset });
    if (!Array.isArray(items) || items.length > 20) throw Error(missing);
    for (const item of items as MeetingRecord[]) {
      if (item.profile !== profile || !item.revision) throw Error(missing);
      list.push({ ...item, destination: "kol" });
    }
    if (items.length < 20) return list;
  }
}
