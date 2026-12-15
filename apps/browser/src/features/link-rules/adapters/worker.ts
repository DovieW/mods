import {
  editorProfile,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import type { TabLoads } from "../../../contracts/tab-load";
import {
  allWebsites,
  gmailProtectedDestination,
  maxRules,
  normalizeDraft,
  rulesForPage,
  selectRule,
  sourcePattern,
  webUrl,
  type LinkRule,
} from "../domain/rules";
import {
  backgroundGrant,
  backgroundHost,
  backgroundSitePattern,
  readBackground,
} from "../domain/background";
import {
  backgroundKey,
  grantsKey,
  readRouting,
  resolveGrants,
  rulesKey,
} from "./storage";

const scriptId = "browser-mods-link-opening-rules";
const file = "link-rules.js";

async function openRuleTab(
  source: chrome.tabs.Tab,
  url: string,
  rule: LinkRule,
  loads: TabLoads,
) {
  const pinned =
    rule.pin === "pinned" || (rule.pin === "source" && source.pinned);
  const after = rule.placement === "near";
  const before = rule.placement === "before";
  const near = after || before;
  const joinGroup = !pinned && source.groupId >= 0 && rule.group === "source";
  const outsideGroup = !pinned && rule.group === "outside";
  let index = near
    ? source.index + Number(after)
    : rule.placement === "start"
      ? 0
      : undefined;

  if ((joinGroup && !near) || (outsideGroup && near && source.groupId >= 0)) {
    const members = await chrome.tabs.query({
      windowId: source.windowId,
      groupId: source.groupId,
    });
    if (members.length) {
      const slots = members.map((tab) => tab.index);
      index =
        before || rule.placement === "start"
          ? Math.min(...slots)
          : Math.max(...slots) + 1;
    }
  }

  const opened = await loads.open(
    {
      windowId: source.windowId,
      ...(index === undefined ? {} : { index }),
      pinned,
      url,
      active: rule.mode === "foreground",
    },
    source.incognito,
  );
  // The link is open even if Chrome changed the group during the operation.
  if (joinGroup && opened.groupId !== source.groupId)
    await chrome.tabs
      .group({ groupId: source.groupId, tabIds: opened.id })
      .catch(() => {});
  if (outsideGroup && opened.groupId >= 0)
    await chrome.tabs.ungroup([opened.id]).catch(() => {});
}

export function registerLinkRules(loads: TabLoads) {
  let queue = Promise.resolve<unknown>(undefined);
  function enqueue<T>(task: () => Promise<T>) {
    const result = queue.then(task);
    queue = result.catch(() => undefined);
    return result;
  }

  let focusSites: Promise<ReadonlySet<string>> | undefined;
  function focusHosts(value: unknown) {
    return new Set(
      readBackground(value)
        .sites.filter((site) => site.returnFocus)
        .map(({ host }) => host),
    );
  }

  async function returnToOpener(
    tab: chrome.tabs.Tab,
    id: number,
    openerId: number,
  ) {
    const start = Date.now();
    focusSites ??= chrome.storage.local.get(backgroundKey).then(
      (stored) => focusHosts(stored[backgroundKey]),
      () => {
        focusSites = undefined;
        return new Set<string>();
      },
    );
    const rules = focusSites;
    const sites = await rules;
    if (!sites.size) return;
    const opener = await chrome.tabs.get(openerId);
    const host = opener.url && webUrl(opener.url)?.hostname.replace(/\.$/, "");
    if (
      !host ||
      !sites.has(host) ||
      opener.windowId !== tab.windowId ||
      opener.incognito !== tab.incognito ||
      opener.pendingUrl ||
      !(await chrome.permissions.contains({
        origins: [backgroundSitePattern(host)],
      }))
    )
      return;
    const [live, latestOpener, window] = await Promise.all([
      chrome.tabs.get(id),
      chrome.tabs.get(openerId),
      chrome.windows.get(tab.windowId),
    ]);
    if (
      Date.now() - start < 350 &&
      rules === focusSites &&
      window.type === "normal" &&
      window.focused &&
      live.active &&
      live.windowId === tab.windowId &&
      live.openerTabId === openerId &&
      latestOpener.windowId === tab.windowId &&
      latestOpener.url === opener.url &&
      !latestOpener.pendingUrl
    )
      await chrome.tabs.update(openerId, { active: true });
  }

  chrome.tabs.onCreated.addListener((tab) => {
    if (tab.active && tab.id !== undefined && tab.openerTabId !== undefined)
      void returnToOpener(tab, tab.id, tab.openerTabId).catch(() => {});
  });

  async function reconcile(reinject = false, restoredSites: string[] = []) {
    const { rules, grants: previous, background } = await readRouting();
    const grants = await resolveGrants(rules, background);
    const matches = grants.includes(allWebsites) ? [allWebsites] : grants;

    const [registered] = await chrome.scripting.getRegisteredContentScripts({
      ids: [scriptId],
    });
    const before = registered?.matches ?? [];
    if (!matches.length && registered) {
      await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
    } else if (matches.length && !registered) {
      await chrome.scripting.registerContentScripts([
        { id: scriptId, js: [file], matches, runAt: "document_start" },
      ]);
    } else if (
      registered &&
      JSON.stringify(before) !== JSON.stringify(matches)
    ) {
      await chrome.scripting.updateContentScripts([
        { id: scriptId, js: [file], matches },
      ]);
    }

    if (
      grants.length !== previous.size ||
      grants.some((pattern) => !previous.has(pattern))
    )
      await chrome.storage.local.set({ [grantsKey]: grants });

    const newlyCovered = reinject
      ? matches
      : matches.filter(
          (pattern) =>
            !before.includes(allWebsites) && !before.includes(pattern),
        );
    const targetsToRestore = restoredSites
      .map(backgroundSitePattern)
      .filter(
        (pattern) => matches.includes(allWebsites) || matches.includes(pattern),
      );
    const covered = [...new Set([...newlyCovered, ...targetsToRestore])];
    if (!covered.length) return;
    const open = await chrome.tabs.query({ url: covered });
    const targets = open.flatMap(({ id, discarded, frozen }) =>
      id === undefined || discarded || frozen ? [] : [id],
    );
    const batchSize = 16;
    for (let start = 0; start < targets.length; start += batchSize) {
      await Promise.allSettled(
        targets.slice(start, start + batchSize).map((tabId) =>
          chrome.scripting.executeScript({
            target: { tabId },
            files: [file],
            injectImmediately: true,
          }),
        ),
      );
    }
  }

  const schedule = (reinject = false, restoredSites: string[] = []) =>
    void enqueue(() => reconcile(reinject, restoredSites)).catch(() => {
      console.error("Browser Mods: Could not apply link opening rules.");
    });

  async function save(id: string | null, input: unknown, edit?: string) {
    const draft = normalizeDraft(input);
    const { rules } = await readRouting(edit);
    if (!draft || (id && !rules.some((rule) => rule.id === id)))
      return {
        error: "This rule could not be saved. Check the site and domain.",
      };
    if (!id && rules.length >= maxRules)
      return { error: `You can save up to ${maxRules} link opening rules.` };
    if (
      rules.some(
        (rule) =>
          rule.id !== id &&
          rule.destination === draft.destination &&
          rule.source === draft.source &&
          rule.subdomains === draft.subdomains,
      )
    )
      return { error: "A rule for this combination of sites already exists." };
    const next: LinkRule = { ...draft, id: id ?? crypto.randomUUID() };
    await writeSettings(
      "local",
      {
        [rulesKey]: id
          ? rules.map((rule) => (rule.id === id ? next : rule))
          : [...rules, next],
      },
      edit,
    );
    return { ok: true };
  }

  async function remove(id: string, edit?: string) {
    const { rules } = await readRouting(edit);
    const next = rules.filter((rule) => rule.id !== id);
    if (next.length !== rules.length)
      await writeSettings("local", { [rulesKey]: next }, edit);
    return { ok: true };
  }

  async function saveBackground(change: unknown, edit?: string) {
    const { background } = await readRouting(edit);
    if (
      change &&
      typeof change === "object" &&
      "enabled" in change &&
      typeof change.enabled === "boolean"
    ) {
      background.enabled = change.enabled;
    } else if (
      change &&
      typeof change === "object" &&
      "host" in change &&
      typeof change.host === "string" &&
      "mode" in change
    ) {
      const host = backgroundHost(change.host);
      if (
        !host ||
        (change.mode !== true && change.mode !== false && change.mode !== null)
      )
        return { error: "Enter a valid website hostname." };
      background.sites = background.sites.filter((site) => site.host !== host);
      if (change.mode !== null) {
        if (background.sites.length === 100)
          return { error: "You can save up to 100 site overrides." };
        background.sites.push({
          host,
          background: change.mode,
          ...(change.mode &&
          "returnFocus" in change &&
          change.returnFocus === true
            ? { returnFocus: true }
            : {}),
        });
      }
    } else return { error: "Invalid background tab setting." };
    await writeSettings("local", { [backgroundKey]: background }, edit);
    return { ok: true };
  }

  async function route(
    sender: chrome.runtime.MessageSender,
    clickedFrom: string,
    rawUrl: string,
    backgroundOnly: boolean,
  ) {
    const sourceTab = sender.tab;
    if (
      sender.frameId !== 0 ||
      sender.documentLifecycle !== "active" ||
      sourceTab?.id === undefined ||
      !sourceTab.active ||
      !sender.url
    )
      return false;
    const source = webUrl(clickedFrom);
    const target = webUrl(rawUrl);
    if (
      !source ||
      !target ||
      sender.origin !== source.origin ||
      webUrl(sender.url)?.origin !== source.origin
    )
      return false;

    const [{ rules, grants, background }, live] = await Promise.all([
      readRouting(),
      chrome.tabs.get(sourceTab.id),
    ]);
    const selected = selectRule(
      rulesForPage(rules, grants, source),
      source,
      gmailProtectedDestination(source, target) ?? target,
    );
    if (
      !live.active ||
      live.url !== source.href ||
      live.pendingUrl ||
      live.incognito !== sourceTab.incognito ||
      live.windowId !== sourceTab.windowId
    )
      return false;
    const pattern = selected
      ? sourcePattern(selected)
      : backgroundOnly
        ? backgroundGrant(background, grants, source)
        : undefined;
    if (
      !pattern ||
      !(await chrome.permissions.contains({ origins: [pattern] }))
    )
      return false;

    if (!selected) {
      await loads.open(
        {
          windowId: live.windowId,
          url: target.href,
          active: false,
        },
        live.incognito,
      );
    } else if (selected.mode === "current") {
      await chrome.tabs.update(sourceTab.id, { url: target.href });
    } else {
      await openRuleTab(live, target.href, selected, loads);
    }
    return true;
  }

  chrome.runtime.onInstalled.addListener(() => {
    schedule(true);
  });
  chrome.runtime.onStartup.addListener(() => {
    schedule();
  });
  chrome.permissions.onAdded.addListener(({ origins }) => {
    if (origins?.length) schedule();
  });
  chrome.permissions.onRemoved.addListener(({ origins }) => {
    if (origins?.length) schedule();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    const update = changes[backgroundKey];
    if (update) {
      focusSites = Promise.resolve(focusHosts(update.newValue));
      const before = readBackground(update.oldValue);
      const after = readBackground(update.newValue);
      schedule(
        false,
        before.sites
          .filter(
            (site) =>
              !site.background &&
              !after.sites.some(
                (next) => next.host === site.host && !next.background,
              ),
          )
          .map(({ host }) => host),
      );
    } else if (rulesKey in changes) schedule();
  });
  chrome.runtime.onMessage.addListener((raw: unknown, sender, send) => {
    if (
      !raw ||
      typeof raw !== "object" ||
      !("type" in raw) ||
      sender.id !== chrome.runtime.id
    )
      return false;
    if (
      raw.type === "mods.linkRules.route" &&
      "source" in raw &&
      typeof raw.source === "string" &&
      "url" in raw &&
      typeof raw.url === "string"
    ) {
      void route(
        sender,
        raw.source,
        raw.url,
        "backgroundOnly" in raw && raw.backgroundOnly === true,
      ).then(send, () => {
        send(false);
      });
      return true;
    }
    if (
      sender.url !== chrome.runtime.getURL("options.html") &&
      !sender.url?.startsWith(chrome.runtime.getURL("options.html") + "#") &&
      !sender.url?.startsWith(chrome.runtime.getURL("options.html") + "?")
    )
      return false;

    const edit = editorProfile(sender.url);
    const failure = () => {
      send({ error: "Could not update link opening rules." });
    };
    if (raw.type === "mods.linkRules.background" && "change" in raw) {
      const { change } = raw;
      void enqueue(() => saveBackground(change, edit)).then(send, failure);
      return true;
    }
    if (
      raw.type === "mods.linkRules.save" &&
      "id" in raw &&
      "draft" in raw &&
      (raw.id === null || typeof raw.id === "string")
    ) {
      const { id, draft } = raw;
      void enqueue(() => save(id, draft, edit)).then(send, failure);
      return true;
    }
    if (
      raw.type === "mods.linkRules.remove" &&
      "id" in raw &&
      typeof raw.id === "string"
    ) {
      const { id } = raw;
      void enqueue(() => remove(id, edit)).then(send, failure);
      return true;
    }
    return false;
  });
}
