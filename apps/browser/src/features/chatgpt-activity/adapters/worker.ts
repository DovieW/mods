import {
  editorProfile,
  hasProfiles,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import { registerOptionalPageLifecycle } from "../../../platform/chrome/optional-page-lifecycle";
import { isOptionsSender } from "../../../platform/chrome/options-sender";
import {
  activityKey,
  activeKey,
  activityOptions,
  siteAccess,
} from "./settings";

const id = "browser-mods-chatgpt-activity";
const file = "chatgpt-activity.js";

async function synchronize(
  previous: Awaited<ReturnType<typeof activityOptions.read>>,
  enabled: boolean,
  injectExisting: boolean,
  persistDesired = false,
) {
  const [active, [script]] = await Promise.all([
    enabled && chrome.permissions.contains(siteAccess),
    chrome.scripting.getRegisteredContentScripts({ ids: [id] }),
  ]);
  const desired = {
    id,
    matches: siteAccess.origins,
    js: [file],
    css: [],
    excludeMatches: [],
    allFrames: false,
    persistAcrossSessions: true,
    world: "ISOLATED" as const,
    runAt: "document_idle" as const,
  };
  const changed =
    !script ||
    JSON.stringify(script.matches?.toSorted()) !==
      JSON.stringify(desired.matches) ||
    JSON.stringify(script.js) !== JSON.stringify(desired.js) ||
    !!script.excludeMatches?.length ||
    !!script.css?.length ||
    !!script.allFrames ||
    script.persistAcrossSessions === false ||
    (script.world ?? "ISOLATED") !== "ISOLATED" ||
    script.runAt !== desired.runAt;
  if (active && changed) {
    if (script) await chrome.scripting.updateContentScripts([desired]);
    else await chrome.scripting.registerContentScripts([desired]);
  } else if (!active && script)
    await chrome.scripting.unregisterContentScripts({ ids: [id] });
  if (
    previous.active !== active ||
    (persistDesired && previous.enabled !== enabled)
  )
    await chrome.storage.local.set({
      [activeKey]: active,
      ...(persistDesired ? { [activityKey]: enabled } : {}),
    });
  if (!active || (!injectExisting && !changed && previous.active)) return;
  const candidate = (
    await chrome.tabs.query({ url: siteAccess.origins })
  ).flatMap(({ id, discarded, frozen }) =>
    id === undefined || discarded || frozen ? [] : [id],
  );
  for (let i = 0; i < candidate.length; i += 16) {
    await Promise.allSettled(
      candidate
        .slice(i, i + 16)
        .map((tabId) =>
          chrome.scripting.executeScript({ target: { tabId }, files: [file] }),
        ),
    );
  }
}

export function registerChatgptActivity() {
  const queue = registerOptionalPageLifecycle({
    origins: siteAccess.origins,
    async reconcile(change) {
      const previous = await activityOptions.read();
      await synchronize(previous, previous.enabled, change.kind === "update");
    },
    onError() {
      console.error(
        "Browser Mods: Could not update the ChatGPT activity indicator.",
      );
    },
  });
  chrome.storage.local.onChanged.addListener((changes) => {
    if (activityKey in changes)
      void queue(async () => {
        if (!(await hasProfiles())) return;
        const current = await activityOptions.read();
        await synchronize(current, current.enabled, false);
      }).catch(() => {});
  });
  chrome.runtime.onMessage.addListener((raw: unknown, sender, send) => {
    if (
      !isOptionsSender(sender) ||
      !raw ||
      typeof raw !== "object" ||
      !("type" in raw) ||
      raw.type !== "mods.chatgptActivity.save" ||
      !("enabled" in raw) ||
      typeof raw.enabled !== "boolean"
    )
      return false;
    const { enabled } = raw;
    void queue(async () => {
      const profiled = await hasProfiles();
      if (profiled) {
        await writeSettings(
          "local",
          { [activityKey]: enabled },
          editorProfile(sender.url),
        );
        const current = await activityOptions.read();
        await synchronize(
          current,
          current.enabled,
          current.enabled && !current.active,
        );
        return;
      }
      const before = await activityOptions.read();
      await synchronize(before, enabled, enabled, true);
    }).then(
      () => {
        send({ ok: true });
      },
      () => {
        send(false);
      },
    );
    return true;
  });
}
