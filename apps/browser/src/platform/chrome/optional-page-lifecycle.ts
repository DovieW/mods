import { hostPermissionsOverlap } from "../../core/rules/host-permissions";

type Change =
  { kind: "startup" | "update" } | { kind: "permission"; origins: string[] };

export function registerOptionalPageLifecycle({
  reconcile,
  origins,
  onError,
}: {
  reconcile: (change: Change) => Promise<void>;
  origins?: readonly string[];
  onError: () => void;
}) {
  let pending: Promise<unknown> = Promise.resolve();
  function queue<T>(task: () => Promise<T>) {
    const work = pending.then(task);
    pending = work.catch(() => undefined);
    return work;
  }
  function refresh(change: Change) {
    void queue(() => reconcile(change)).catch(onError);
  }
  chrome.runtime.onStartup.addListener(() => {
    refresh({ kind: "startup" });
  });
  chrome.runtime.onInstalled.addListener(({ reason }) => {
    if (reason !== "install") refresh({ kind: "update" });
  });
  const permissionChanged = ({
    origins: changed,
  }: chrome.permissions.Permissions) => {
    if (
      changed?.length &&
      (!origins ||
        changed.some((grant) =>
          origins.some((origin) => hostPermissionsOverlap(grant, origin)),
        ))
    )
      refresh({ kind: "permission", origins: changed });
  };
  chrome.permissions.onAdded.addListener(permissionChanged);
  chrome.permissions.onRemoved.addListener(permissionChanged);
  return queue;
}
