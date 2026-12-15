import { useEffect, useState } from "react";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import { instantFolder as port } from "../adapters/instant-folder";

export function InstantBookmarkSettings() {
  const [data, setData] = useState<Awaited<ReturnType<typeof port.read>>>();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    void port.read().then(
      (next) => {
        if (current) setData(next);
      },
      () => {
        if (current) setError("Could not load bookmark folders.");
      },
    );
    return () => {
      current = false;
    };
  }, []);

  async function change(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await task();
      setData(await port.read());
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not save the folder.",
      );
    } finally {
      setBusy(false);
    }
  }

  const folders = data?.folders;
  const saved = folders?.find(({ id }) => id === data?.id);
  const choices = (folders ?? []).filter(
    ({ id, path, title }) =>
      id === data?.id ||
      `${path} ${title}`
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  const visible = saved
    ? [saved, ...choices.filter(({ id }) => id !== saved.id).slice(0, 99)]
    : choices.slice(0, 100);
  return (
    <section aria-labelledby="instant-bookmark-settings">
      <h3 id="instant-bookmark-settings" tabIndex={-1}>
        Instant Bookmark
      </h3>
      <p>
        Save the current page to a fixed folder from the palette or an assigned
        shortcut.
      </p>
      {data && !folders && (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void change(async () => {
              if (!(await port.allow()))
                throw Error("Bookmarks access was declined.");
            })
          }
        >
          Allow bookmarks access
        </button>
      )}
      {folders && (
        <>
          <label className="field">
            Find a bookmark folder
            <Input
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
            />
          </label>
          <label className="field">
            Instant Bookmark folder
            <Select
              aria-label="Instant Bookmark folder"
              value={saved?.id || "none"}
              disabled={busy}
              options={[
                ["none", "Choose a folder"],
                ...visible.map(
                  ({ id, path, title }) =>
                    [id, [path, title].filter(Boolean).join(" / ")] as const,
                ),
              ]}
              onValueChange={(value) =>
                void change(async () => {
                  await port.save(value === "none" ? "" : value);
                  setStatus(
                    value === "none"
                      ? "Instant Bookmark folder cleared."
                      : "Instant Bookmark folder saved.",
                  );
                })
              }
            />
          </label>
          {choices.length > visible.length && (
            <p className="muted">
              Narrow the folder search to see more matches.
            </p>
          )}
          {data.id && !saved && (
            <p role="status">
              The saved folder was removed. Choose another folder.
            </p>
          )}
        </>
      )}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
