import { useEffect, useState } from "react";
import { RefreshCw, Download, ArrowUpRight } from "lucide-react";
import { Input } from "../../../ui/input";
import { usage, watch, download } from "../adapters/storage";
const bytes = (n: number) =>
  n < 1024 ? String(n) + " B" : (n / 1024).toFixed(1) + " KiB";
const percent = (value: number, total: number) =>
  String(Math.round((value * 100) / Math.max(1, total))) + "%";
type Data = Awaited<ReturnType<typeof usage>>;
export function BrowserSync() {
  const [data, setData] = useState<Data>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [filter, setFilter] = useState("");
  const refresh = () => {
    setRevision((n) => n + 1);
  };
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = watch(() => {
      clearTimeout(timer);
      timer = setTimeout(refresh, 200);
    });
    void usage().then(
      (result) => {
        if (live) {
          setData(result);
          setError("");
        }
      },
      () => {
        if (live) setError("Could not read sync storage. Try refreshing.");
      },
    );
    return () => {
      live = false;
      clearTimeout(timer);
      stop();
    };
  }, [revision]);
  const items =
    data?.rows.filter((r) =>
      (r.group + " " + r.label).toLowerCase().includes(filter.toLowerCase()),
    ) ?? [];
  return (
    <section className="browser-sync">
      <header>
        <h3 tabIndex={-1} id="browser-sync">
          Chrome Sync storage
        </h3>
        <button onClick={refresh}>
          <RefreshCw size={15} /> Refresh
        </button>
        {data && (
          <button
            onClick={() => {
              download(data);
            }}
          >
            <Download size={15} /> Export usage
          </button>
        )}
      </header>
      {error && <p role="alert">{error}</p>}
      {data ? (
        <>
          <div className="sync-total">
            <div>
              <strong>{bytes(data.used)}</strong> of{" "}
              {bytes(data.limits.capacity)} used{" "}
              <span>{bytes(data.free)} free</span>
            </div>
            <progress
              aria-label="Bytes in use"
              value={data.used}
              max={data.limits.capacity}
            />
            <div>
              {data.rows.length} of {data.limits.items} items{" "}
              <span>{bytes(data.limits.perItem)} limit per item</span>
            </div>
          </div>
          <p>
            Checked at {new Date(data.at).toLocaleTimeString()}. This measures
            Browser Mods storage on this device. It can’t confirm delivery to
            another browser.
          </p>
          {(data.free < data.limits.capacity * 0.1 ||
            data.rows.length >= data.limits.items * 0.9) && (
            <p className="sync-alert">
              Storage is nearly full. Review the largest groups below before
              sharing more data.
            </p>
          )}
          {data.near > 0 && (
            <p className="sync-alert">
              {data.near} items use at least 90% of the per-item limit.
            </p>
          )}
          <h3>Storage by feature</h3>
          {data.groups.length === 0 && (
            <p>
              No Browser Mods items in Chrome Sync yet. Manage sharing in{" "}
              <a href="#Profiles">Profiles</a>.
            </p>
          )}
          {data.groups.map((group) => (
            <div key={group.name} className="sync-feature">
              {group.name === "Other preferences" ? (
                <span>{group.name}</span>
              ) : (
                <a href={"#" + encodeURIComponent(group.name)}>
                  {group.name} <ArrowUpRight size={13} />
                </a>
              )}
              <small>
                {group.items} {group.items === 1 ? "item" : "items"}
              </small>
              <progress
                aria-label={group.name + " share"}
                value={group.bytes}
                max={Math.max(1, data.used)}
              />
              <span>
                {bytes(group.bytes)} · {percent(group.bytes, data.used)}
              </span>
            </div>
          ))}
          <h3>Items by size</h3>
          <p>
            The report and JSON export omit stored values, names and raw storage
            keys. Large shared profiles can span several items.
          </p>
          <Input
            type="search"
            aria-label="Filter storage items"
            placeholder="Filter by feature or item type"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
            }}
          />
          <div
            className="sync-items"
            tabIndex={0}
            role="region"
            aria-label="Storage items"
          >
            {items.map((r) => (
              <div key={r.label}>
                <span>
                  {r.label}
                  <small>{r.group}</small>
                </span>
                <span title={String(r.bytes) + " bytes"}>
                  {bytes(r.bytes)}
                  <small>
                    {percent(r.bytes, data.limits.perItem)} of item limit
                  </small>
                </span>
              </div>
            ))}
            {!items.length && <p>No matching items</p>}
          </div>
        </>
      ) : (
        !error && <p role="status">Reading Chrome Sync usage…</p>
      )}
    </section>
  );
}
