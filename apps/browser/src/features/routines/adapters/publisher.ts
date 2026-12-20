import { desktopRoutines } from "../../ai-provider/public-settings";
import { inspect } from "../domain/library";
import { readLibrary, updateLibrary } from "./store";

export async function candidate(profile: string) {
  const raw = await desktopRoutines(profile);
  return inspect(raw, await readLibrary());
}

// Read only reviewed, enrolled connections. A missing host never discards
// the last known library and cannot silently switch a profile.
export async function refreshPublisher() {
  const old = await readLibrary();
  if (!old.connection || !old.managed) return;
  const raw = await desktopRoutines(old.connection);
  const next = await inspect(raw, old);
  if (next.revision === old.managed.revision) return;
  await updateLibrary(async (data) => {
    if (
      !data.managed ||
      data.managed.publisher !== old.managed?.publisher ||
      data.connection !== old.connection
    )
      throw Error("Connection changed.");
    data.managed = await inspect(raw, data);
  });
}
