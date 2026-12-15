import { useEffect, useMemo, useState } from "react";
import {
  listOpenGroups,
  rankGroups,
  type GroupEntry,
} from "../../tabs/public-ui";
import type { SavedGroupSummary } from "../../../contracts/worker-messages";
import type { WorkspacePort } from "../adapters/browser";
import type { Result } from "./model";

export function useGroupPicker(
  scope: "" | "groups" | "saved groups",
  query: string,
  port: WorkspacePort,
) {
  const [groups, setGroups] = useState<GroupEntry[]>();
  const [saved, setSaved] = useState<SavedGroupSummary[]>();
  const [incognito, setIncognito] = useState(false);
  const [status, setStatus] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setGroups(undefined);
    setSaved(undefined);
    setStatus("");
    setFailed(false);
    if (!scope) return;
    const controller = new AbortController();
    const disposed = () => controller.signal.aborted;
    void (async () => {
      const source = await port.currentTab();
      if (disposed()) return;
      setIncognito(source.incognito);
      if (scope === "groups") {
        const items = await listOpenGroups();
        if (!disposed()) setGroups(items);
      } else {
        const items = source.incognito ? [] : await port.listSavedGroups();
        if (!disposed()) setSaved(items);
      }
    })().catch(() => {
      if (!disposed()) setFailed(true);
    });
    return () => {
      controller.abort();
    };
  }, [port, scope]);

  const results = useMemo(() => {
    if (scope === "saved groups") {
      const search = query.trim().toLocaleLowerCase();
      return (saved ?? []).flatMap<Result>(({ id, title, color, count }) => {
        const name = title || "Unnamed group";
        if (!name.toLocaleLowerCase().includes(search)) return [];
        return [
          {
            id: `restore-group-${id}`,
            label: `Reopen ${name}`,
            icon: "tab-groups",
            detail: `${color} · ${tabCount(count)} · Opens a new group in this window`,
            group: "Saved tab groups",
            run: () => port.changeSavedGroup({ action: "restore", id }),
          },
          {
            id: `remove-group-${id}`,
            label: `Remove saved ${name}`,
            icon: "tab-groups",
            detail: "Removes the saved copy and keeps open tabs",
            group: "Saved tab groups",
            stay: true,
            run: async () => {
              setStatus(await port.changeSavedGroup({ action: "remove", id }));
              setSaved((items) => items?.filter((item) => item.id !== id));
            },
          },
        ];
      });
    }
    return rankGroups(groups ?? [], query)
      .slice(0, incognito ? 50 : 33)
      .flatMap<Result>(
        ({ id, windowId, title, windowLabel, color, count, duplicate }) => {
          const detail = `${windowLabel} · ${color} · ${tabCount(count)}${duplicate ? " · Possible duplicate" : ""}`;
          const groupResults: Result[] = [
            {
              id: `jump-group-${id}`,
              label: `Jump to ${title}`,
              icon: "tab-groups",
              detail,
              group: "Tab groups",
              run: () => port.groupAction(id, windowId, "jump"),
            },
            {
              id: `new-in-group-${id}`,
              label: `Open new tab in ${title}`,
              icon: "tab-groups",
              detail,
              group: "Tab groups",
              run: () => port.groupAction(id, windowId, "new-tab"),
            },
          ];
          if (!incognito)
            groupResults.push({
              id: `save-group-${id}`,
              label: `Save tab group ${title}`,
              icon: "tab-groups",
              detail: `${detail} · Saves a copy on this device`,
              group: "Tab groups",
              stay: true,
              run: async () => {
                setStatus(
                  await port.changeSavedGroup({
                    action: "save",
                    groupId: id,
                    windowId,
                  }),
                );
              },
            });
          return groupResults;
        },
      );
  }, [groups, incognito, port, query, saved, scope]);

  return {
    results,
    status,
    empty: failed
      ? "Could not load tab groups."
      : scope === "saved groups"
        ? incognito
          ? "Saved groups are available in regular windows."
          : !saved
            ? "Loading saved groups…"
            : saved.length
              ? "No matching saved groups."
              : "To save a group, choose Find tab groups first."
        : groups
          ? "No matching tab groups."
          : "Loading tab groups…",
  };
}

function tabCount(count: number) {
  return `${count} ${count === 1 ? "tab" : "tabs"}`;
}
