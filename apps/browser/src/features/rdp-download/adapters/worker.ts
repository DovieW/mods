import { listenerScope } from "../../../platform/chrome/listeners";
import {
  downloadTimeout,
  isExpectedDownload,
  isMicrosoftSignIn,
  isPortalDownload,
  microsoftAccountOrigin,
  portalAddress,
  preferenceKey,
  readPreferences,
  runPrefix,
  type Portal,
  type Preferences,
  type Run,
} from "../domain/portal";
import {
  acceptPolicy,
  inspectPortal,
  inspectSignIn,
  isFreshPortalVisit,
  selectMicrosoftAccount,
  submitFilledF5,
} from "./page";
import { loadRdpPreferences, readRdpRun } from "./storage";
import { nativeHost, remoteDesktopIsActive } from "./native";
import {
  microsoftForm,
  microsoftSecurityKey,
  type MicrosoftStage,
} from "./microsoft";

export function registerRdpHelper() {
  const scope = listenerScope();
  const downloadScope = listenerScope();
  let settings: Preferences | undefined;
  const configured = async () => {
    settings = await loadRdpPreferences().catch(() => ({ enabled: false }));
    return settings;
  };
  let prefs = configured();
  const ownedTabs = new Set<number>();
  const storedRuns = (state: Record<string, unknown>) =>
    Object.entries(state).filter(([key]) => key.startsWith(runPrefix));
  const restored = prefs
    .then(async ({ enabled, portal }) => {
      if (!enabled || !portal) return;
      for (const [key] of storedRuns(await chrome.storage.session.get(null)))
        ownedTabs.add(Number(key.slice(runPrefix.length)));
    })
    .catch(() => {});
  const jobs = new Map<number, Promise<void>>();
  let downloadQueue = Promise.resolve();
  const serializeDownload = (task: () => Promise<void>) =>
    (downloadQueue = downloadQueue.catch(() => {}).then(task));
  const alarmPrefix = "rdp-download:";
  const downloadAlarm = (id: number) => `${alarmPrefix}${id}`;
  const signInAlarmPrefix = "rdp-sign-in:";
  const signInAlarm = (id: number) => `${signInAlarmPrefix}${id}`;

  const write = (id: number, run: Run) => {
    ownedTabs.add(id);
    return chrome.storage.session.set({ [`${runPrefix}${id}`]: run });
  };
  const clear = (id: number) => {
    ownedTabs.delete(id);
    return Promise.all([
      chrome.storage.session.remove(`${runPrefix}${id}`),
      chrome.alarms.clear(downloadAlarm(id)),
      chrome.alarms.clear(signInAlarm(id)),
    ]);
  };
  const currentUrl = async (id: number) => {
    const tab = await chrome.tabs.get(id).catch(() => null);
    return tab?.url;
  };
  const focusedPage = async (id: number, url: string) => {
    const tab = await chrome.tabs.get(id).catch(() => null);
    return (
      tab?.url === url &&
      tab.active &&
      !tab.pendingUrl &&
      (await chrome.windows.get(tab.windowId)).focused
    );
  };
  const result = async <Args extends unknown[], Value>(
    id: number,
    func: (...args: Args) => Value,
    args: Args,
    documentId?: string,
  ) => {
    const [entry] = await chrome.scripting
      .executeScript({
        target: documentId
          ? { tabId: id, documentIds: [documentId] }
          : { tabId: id },
        func,
        args,
      })
      .catch(() => []);
    return entry;
  };

  const permitted = (portal: Portal) =>
    chrome.permissions.contains({
      origins: [portal.origin + "/*"],
      permissions: ["downloads"],
    });
  const stillEnabled = async (portal: Portal, id: number, url: string) => {
    const settings = await loadRdpPreferences();
    return (
      settings.enabled &&
      settings.portal?.origin === portal.origin &&
      settings.portal.path === portal.path &&
      settings.portal.desktop === portal.desktop &&
      (await permitted(portal)) &&
      (await focusedPage(id, url))
    );
  };

  async function downloadPreferences(
    portal: Portal,
    id: number,
    url: string,
    run: Run | undefined,
    checkFocus = true,
  ) {
    const live = await loadRdpPreferences();
    if (
      !live.enabled ||
      live.autoDownload === false ||
      (live.downloadAfterFlow !== false &&
        run?.phase !== "ready" &&
        run?.phase !== "waiting") ||
      live.portal?.origin !== portal.origin ||
      live.portal.path !== portal.path ||
      live.portal.desktop !== portal.desktop ||
      !(await permitted(portal))
    )
      return;
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (tab?.url !== url || tab.pendingUrl) return;
    if (
      checkFocus &&
      live.pauseDownloadWhenInactive !== false &&
      (!tab.active || !(await chrome.windows.get(tab.windowId)).focused)
    )
      return;
    return live;
  }

  async function runMicrosoftAutofill(
    id: number,
    url: string,
    portal: Portal,
    account: string,
  ) {
    const documentMatches = async () => {
      const live = await loadRdpPreferences();
      if (
        !live.enabled ||
        !live.nativeAutofill ||
        live.portal?.origin !== portal.origin ||
        live.portal.account !== account ||
        !(await chrome.permissions.contains({
          permissions: ["nativeMessaging"],
          origins: [microsoftAccountOrigin + "/*"],
        }))
      )
        return false;
      return focusedPage(id, url);
    };
    const run = await readRdpRun(id);
    if (run?.phase !== "waiting") return;
    const attempted = run.microsoftShortcuts ?? [];
    const submitted = run.microsoftSubmitted ?? [];
    const status = (microsoftStatus: NonNullable<Run["microsoftStatus"]>) =>
      write(id, {
        ...run,
        microsoftShortcuts: attempted,
        microsoftSubmitted: submitted,
        microsoftStatus,
      });
    if (!(await documentMatches())) {
      await status("waiting-for-focus");
      return;
    }
    const stages: MicrosoftStage[] = ["username", "password"];
    const remaining = stages.filter((stage) => !submitted.includes(stage));
    while (remaining.length) {
      await status("looking-for-form");
      const detected = await result(id, microsoftForm, [
        url,
        account,
        remaining,
        "detect",
      ]);
      const stage = detected?.result;
      if (!stage || !detected.documentId) return;
      // The password screen can render after the initial key check.
      if (
        stage === "password" &&
        (await loadRdpPreferences()).preferSecurityKey &&
        (await preferMicrosoftSecurityKey(id, url, portal, false))
      )
        return;
      const wasAttempted = attempted.includes(stage);
      const alreadyFilled =
        wasAttempted &&
        (
          await result(
            id,
            microsoftForm,
            [url, account, [stage], "filled"],
            detected.documentId,
          )
        )?.result;
      if (!alreadyFilled) {
        if (wasAttempted && run.microsoftStatus !== "waiting-for-focus") {
          await status("no-fill");
          return;
        }
        const focus = await result(
          id,
          microsoftForm,
          [url, account, [stage], "focus"],
          detected.documentId,
        );
        if (!focus?.result || !(await documentMatches())) {
          await status("waiting-for-focus");
          return;
        }
        await status("sending-shortcut");
        if (!(await documentMatches())) {
          await status("waiting-for-focus");
          return;
        }
        const reply: unknown = await chrome.runtime
          .sendNativeMessage(nativeHost, { action: "bitwarden-autofill-alt-b" })
          .catch(() => null);
        if (
          !reply ||
          typeof reply !== "object" ||
          !("ok" in reply) ||
          reply.ok !== true
        ) {
          await status("helper-failed");
          return;
        }
        if (!wasAttempted) attempted.push(stage);
        await status("waiting-for-fill");
        const filled = await result(
          id,
          microsoftForm,
          [url, account, [stage], "wait"],
          detected.documentId,
        );
        if (!filled?.result) {
          await status(
            (await documentMatches()) ? "no-fill" : "waiting-for-focus",
          );
          return;
        }
      }
      if (!(await documentMatches())) {
        await status("waiting-for-focus");
        return;
      }
      submitted.push(stage);
      await status("submitting");
      if (!(await documentMatches())) {
        submitted.pop();
        await status("waiting-for-focus");
        return;
      }
      await result(
        id,
        microsoftForm,
        [url, account, [stage], "submit"],
        detected.documentId,
      );
      // Microsoft can replace the sign-in form before Chrome returns the script result.
      if (stage === "password") return;
      remaining.splice(remaining.indexOf(stage), 1);
      if (!remaining.length || !(await documentMatches())) return;
    }
  }

  async function preferMicrosoftSecurityKey(
    id: number,
    url: string,
    portal: Portal,
    wait: boolean,
  ) {
    let run = await readRdpRun(id);
    if (run?.phase !== "waiting") return false;
    if (run.microsoftSecurityKey === "selected") return true;
    for (let step = 0; step < 2; step++) {
      const optionsOpened = run.microsoftSecurityKey === "options";
      const choice = await result(id, microsoftSecurityKey, [
        url,
        wait || optionsOpened ? "wait" : "inspect",
        optionsOpened,
      ]);
      if (!choice?.result || !choice.documentId) return optionsOpened;
      const live = await loadRdpPreferences();
      if (
        !live.enabled ||
        !live.preferSecurityKey ||
        live.portal?.account !== portal.account ||
        live.portal?.origin !== portal.origin ||
        !(await chrome.permissions.contains({
          origins: [microsoftAccountOrigin + "/*"],
        })) ||
        !(await focusedPage(id, url))
      )
        return optionsOpened;
      const next: Run = { ...run, microsoftSecurityKey: choice.result };
      await write(id, next);
      if (!(await focusedPage(id, url))) {
        await write(id, run);
        return optionsOpened;
      }
      const clicked = await result(
        id,
        microsoftSecurityKey,
        [url, choice.result, optionsOpened],
        choice.documentId,
      );
      if (clicked?.result === null) {
        await write(id, run);
        return optionsOpened;
      }
      if (choice.result === "selected") return true;
      run = next;
      if (!(await focusedPage(id, url))) return true;
    }
    return true;
  }

  async function restartAtPortalHome(
    portal: Portal,
    id: number,
    url: string,
    recoveryRun?: Run,
    documentId?: string,
  ) {
    if (
      !(await stillEnabled(portal, id, url)) ||
      (recoveryRun &&
        ((await loadRdpPreferences()).autoDownload === false ||
          (documentId &&
            !(await result(
              id,
              inspectPortal,
              [portal, url, "identify"],
              documentId,
            )))))
    )
      return;
    await write(id, {
      phase: "waiting",
      ...(recoveryRun ? { portalRestarted: true } : {}),
    });
    if (
      (await stillEnabled(portal, id, url)) &&
      (!recoveryRun || (await loadRdpPreferences()).autoDownload !== false)
    ) {
      await chrome.tabs.update(id, { url: portal.origin + "/" });
    } else if (recoveryRun && (await currentUrl(id)) === url) {
      await write(id, recoveryRun);
    }
  }

  async function recoverStalledRun(
    portal: Portal,
    id: number,
    url: string,
    run: Run,
    documentId?: string,
  ) {
    if (run.portalRestarted) {
      await write(id, { ...run, phase: "stopped" });
      return;
    }
    await restartAtPortalHome(portal, id, url, run, documentId);
  }

  async function recoverUnfamiliarPage(
    portal: Portal,
    id: number,
    url: string,
    run: Run | undefined,
    documentId?: string,
  ) {
    if (
      (run?.phase !== "waiting" && run?.phase !== "ready") ||
      !(await stillEnabled(portal, id, url)) ||
      (await loadRdpPreferences()).autoDownload === false ||
      (await remoteDesktopIsActive()) === true ||
      !(await focusedPage(id, url))
    )
      return;
    await recoverStalledRun(portal, id, url, run, documentId);
  }

  const readSignInPage = async (id: number, url: string) =>
    chrome.scripting
      .executeScript({
        target: { tabId: id },
        func: inspectSignIn,
        args: [url],
      })
      .then(([page]) => page)
      .catch((error: unknown) =>
        error instanceof Error && /is showing error page/i.test(error.message)
          ? { documentId: "browser-error", result: "stalled" as const }
          : undefined,
      );

  async function watchSignIn(
    portal: Portal,
    id: number,
    url: string,
    run: Run,
  ) {
    if (
      run.phase !== "waiting" ||
      !(await stillEnabled(portal, id, url)) ||
      (await loadRdpPreferences()).autoDownload === false
    )
      return false;
    const page = await readSignInPage(id, url);
    if (!page?.documentId || page.result === "changed") return false;
    if (run.signIn?.documentId !== page.documentId) {
      const deadline = Date.now() + downloadTimeout;
      await write(id, {
        ...run,
        signIn: { documentId: page.documentId, deadline },
      });
      await chrome.alarms.create(signInAlarm(id), { when: deadline });
    } else if (
      page.result === "stalled" &&
      Date.now() >= run.signIn.deadline &&
      (await remoteDesktopIsActive()) !== true &&
      (await focusedPage(id, url))
    ) {
      const latestPage = await readSignInPage(id, url);
      if (
        latestPage?.documentId === page.documentId &&
        latestPage.result === "stalled"
      ) {
        await recoverStalledRun(portal, id, url, run);
        return true;
      }
    }
    return false;
  }

  async function recoverLaunchError(portal: Portal, id: number, url: string) {
    const denied = await chrome.scripting
      .executeScript({
        target: { tabId: id },
        func: () => {
          const navigation = performance.getEntriesByType("navigation")[0] as
            PerformanceNavigationTiming | undefined;
          return navigation?.responseStatus === 403;
        },
      })
      .then(([entry]) => entry?.result)
      .catch((error: unknown) => {
        // Chrome's generated HTTP error document cannot run extension scripts.
        return (
          error instanceof Error && /is showing error page/i.test(error.message)
        );
      });
    if (denied) await restartAtPortalHome(portal, id, url);
  }

  async function handlePage(id: number, url: string) {
    const { enabled, portal, policyOrigin } = await prefs;
    if (!enabled) return;
    const address = portalAddress(url);
    const shouldAccept =
      policyOrigin &&
      address?.origin === policyOrigin &&
      address.pathname === "/my.policy";
    if (shouldAccept) {
      let run: Run | undefined;
      if (!(await focusedPage(id, url))) return;
      if (portal?.origin === policyOrigin) {
        await restored;
        run = await readRdpRun(id);
        if (run?.phase !== "waiting" && (await currentUrl(id)) === url) {
          run = { phase: "waiting" };
          await write(id, run);
        }
        if (run && (await watchSignIn(portal, id, url, run))) return;
        run = await readRdpRun(id);
      }
      const policyEnabled = async (current: Preferences) =>
        current.enabled &&
        current.policyOrigin === policyOrigin &&
        (await chrome.permissions.contains({
          origins: [policyOrigin + "/*"],
        })) &&
        (await focusedPage(id, url));
      const current = await loadRdpPreferences();
      if (!(await policyEnabled(current))) return;
      const acknowledged = await result(id, acceptPolicy, [url]);
      const recovering = run?.f5Recovery === "microsoft-visited";
      if (
        acknowledged?.result ||
        !run ||
        (run.f5Submitted && !recovering) ||
        !current.autoSubmitF5
      )
        return;
      const ready = await result(id, submitFilledF5, [url, "wait"]);
      if (!ready?.result || !ready.documentId) return;
      const live = await loadRdpPreferences();
      if (!live.autoSubmitF5 || !(await policyEnabled(live))) return;
      await write(
        id,
        recovering
          ? {
              phase: "waiting",
              f5Submitted: true,
              f5Recovery: "submitted",
              ...(run.portalRestarted ? { portalRestarted: true } : {}),
            }
          : { ...run, f5Submitted: true },
      );
      if (!(await focusedPage(id, url))) {
        if ((await currentUrl(id)) === url) await write(id, run);
        return;
      }
      const submitted = await result(
        id,
        submitFilledF5,
        [url, "submit"],
        ready.documentId,
      );
      if (submitted?.result === false) await write(id, run);
      return;
    }
    if (!portal) return;
    await restored;
    if (address?.origin !== portal.origin) {
      let microsoftRun =
        address && isMicrosoftSignIn(address) && ownedTabs.has(id)
          ? await readRdpRun(id)
          : undefined;
      if (
        address &&
        microsoftRun &&
        (await chrome.permissions.contains({
          origins: [address.origin + "/*"],
        }))
      ) {
        if (await watchSignIn(portal, id, url, microsoftRun)) return;
        microsoftRun = await readRdpRun(id);
      }
      if (
        microsoftRun?.phase === "waiting" &&
        microsoftRun.f5Submitted &&
        !microsoftRun.f5Recovery &&
        (await currentUrl(id)) === url
      ) {
        await write(id, { ...microsoftRun, f5Recovery: "microsoft-visited" });
      }
      if (
        portal.account &&
        address?.origin === microsoftAccountOrigin &&
        microsoftRun?.phase === "waiting" &&
        (await chrome.permissions.contains({
          origins: [microsoftAccountOrigin + "/*"],
        })) &&
        (await focusedPage(id, url))
      ) {
        const live = await loadRdpPreferences();
        if (
          live.enabled &&
          live.portal?.origin === portal.origin &&
          live.portal.account === portal.account
        ) {
          await result(id, selectMicrosoftAccount, [url, portal.account]);
          const selected =
            live.preferSecurityKey &&
            (await preferMicrosoftSecurityKey(id, url, portal, false));
          if (
            !selected &&
            live.nativeAutofill &&
            address.pathname.endsWith("/saml2")
          )
            await runMicrosoftAutofill(id, url, portal, portal.account);
          if (
            !selected &&
            live.preferSecurityKey &&
            (await focusedPage(id, url))
          )
            await preferMicrosoftSecurityKey(id, url, portal, true);
        }
      }
      if (
        ownedTabs.has(id) &&
        (!address ||
          !isMicrosoftSignIn(address) ||
          microsoftRun?.phase === "ready") &&
        (await currentUrl(id)) === url
      )
        await clear(id);
      return;
    }
    const previous = await readRdpRun(id);
    if (address.pathname === portal.path) {
      if (previous?.signIn) await chrome.alarms.clear(signInAlarm(id));
      await handleDesktopPage(portal, id, url, previous);
      return;
    }
    if (!(await focusedPage(id, url)) || !(await permitted(portal))) return;
    if (
      address.pathname === "/vdesk/hangup.php3" ||
      (address.pathname === "/my.logout.php3" &&
        address.searchParams.get("errorcode") === "22")
    ) {
      const page = await result(id, inspectPortal, [portal, url, "inspect"]);
      if (page?.result === "reset-needed" && !previous?.portalRestarted)
        await restartAtPortalHome(portal, id, url);
      return;
    }
    if (
      address.pathname.startsWith("/f5vdi/rdp/launch/") &&
      address.pathname !== "/f5vdi/rdp/launch/"
    ) {
      if (!previous?.portalRestarted) await recoverLaunchError(portal, id, url);
      return;
    }
    const waiting: Run =
      previous?.phase === "waiting" ? previous : { phase: "waiting" };
    if (address.pathname === "/" || address.pathname === "/my.policy") {
      if (!previous || previous.phase !== "waiting") await write(id, waiting);
      if (address.pathname === "/my.policy")
        await watchSignIn(portal, id, url, waiting);
      return;
    }

    if (address.pathname === "/my.logout.php3") return;
    if (previous?.phase === "requested") {
      if (Date.now() >= (previous.started ?? Infinity) + downloadTimeout)
        await serializeDownload(() =>
          recoverMissingDownload(portal, id, url, previous),
        );
      return;
    }
    await recoverUnfamiliarPage(portal, id, url, previous);
  }

  async function handleDesktopPage(
    portal: Portal,
    id: number,
    url: string,
    previous: Run | undefined,
  ) {
    if (previous?.phase === "requested") {
      if (
        previous.started !== undefined &&
        Date.now() >= previous.started + downloadTimeout
      )
        await serializeDownload(() =>
          recoverMissingDownload(portal, id, url, previous),
        );
      return;
    }
    if (previous?.phase === "stopped" && previous.portalRestarted) return;
    if (
      previous?.desktopDocumentId &&
      (previous.phase === "connected" ||
        (previous.phase === "downloaded" &&
          Date.now() >= (previous.started ?? 0) + downloadTimeout)) &&
      (await loadRdpPreferences()).downloadAfterFlow !== false
    ) {
      if (
        (await downloadPreferences(portal, id, url, {
          ...previous,
          phase: "ready",
        })) &&
        (await focusedPage(id, url)) &&
        (await result(
          id,
          inspectPortal,
          [portal, url, "identify"],
          previous.desktopDocumentId,
        )) &&
        (await remoteDesktopIsActive()) === false &&
        (await loadRdpPreferences()).autoDownload !== false
      )
        await restartAtPortalHome(
          portal,
          id,
          url,
          previous,
          previous.desktopDocumentId,
        );
      return;
    }
    let run = previous;
    const live = await downloadPreferences(portal, id, url, run, false);
    if (!live) {
      if (
        (run?.phase === "waiting" || run?.phase === "ready") &&
        (await loadRdpPreferences()).autoDownload === false &&
        (await currentUrl(id)) === url
      )
        await write(id, { ...run, phase: "stopped" });
      return;
    }
    if (run?.phase === "waiting") {
      const visit = await result(id, inspectPortal, [portal, url, "identify"]);
      if (visit?.result === "ready" && visit.documentId) {
        run = { ...run, phase: "ready", desktopDocumentId: visit.documentId };
        await write(id, run);
      } else if (live.downloadAfterFlow !== false) {
        if (visit?.documentId) await write(id, { ...run, phase: "stopped" });
        return;
      }
    }
    const pendingRun = run;
    const canInspect = await downloadPreferences(portal, id, url, pendingRun);
    if (!canInspect) return;
    const page = await result(
      id,
      inspectPortal,
      [portal, url, "inspect"],
      canInspect.downloadAfterFlow !== false
        ? pendingRun?.desktopDocumentId
        : undefined,
    );
    const current = await downloadPreferences(portal, id, url, pendingRun);
    if (!current || !page?.documentId) return;
    if (
      current.downloadAfterFlow !== false &&
      page.documentId !== pendingRun?.desktopDocumentId
    )
      return;
    if (page.result !== "ready") {
      if (page.result === "missing" && pendingRun?.phase === "ready") {
        await recoverUnfamiliarPage(
          portal,
          id,
          url,
          pendingRun,
          page.documentId,
        );
        return;
      }
      await write(id, { ...pendingRun, phase: "stopped" });
      return;
    }
    const waiting: Run =
      pendingRun?.phase === "ready"
        ? pendingRun
        : {
            phase: "waiting",
            ...(pendingRun?.portalRestarted ? { portalRestarted: true } : {}),
          };

    // Downloads have no tab ID. Allow only one outstanding request for the portal.
    await serializeDownload(async () => {
      if (!(await downloadPreferences(portal, id, url, pendingRun))) return;
      const connected = await remoteDesktopIsActive();
      if (!(await downloadPreferences(portal, id, url, pendingRun))) return;
      const latest = await readRdpRun(id);
      if (
        latest?.phase === "requested" &&
        Date.now() - (latest.started ?? 0) <= downloadTimeout
      )
        return;
      if (connected === true) {
        if (
          latest?.phase !== "connected" ||
          latest.desktopDocumentId !== page.documentId
        )
          await write(id, {
            phase: "connected",
            ...(page.documentId ? { desktopDocumentId: page.documentId } : {}),
          });
        return;
      }
      if (
        latest &&
        !(latest.phase === "connected" && connected === false) &&
        (latest.phase === "requested" ||
          latest.phase === "downloaded" ||
          (latest.desktopDocumentId && latest.phase !== "ready"))
      ) {
        const visit = await result(id, isFreshPortalVisit, []);
        if (!visit?.result || visit.documentId === latest.desktopDocumentId)
          return;
      }
      const started = Date.now();
      const state = await chrome.storage.session.get(null);
      const pending = storedRuns(state).some(([, value]) => {
        const other = value as Run | undefined;
        return (
          other?.phase === "requested" &&
          started - (other.started ?? 0) <= downloadTimeout
        );
      });
      if (pending) {
        await write(id, { ...waiting, phase: "stopped" });
        return;
      }
      const requested: Run = {
        ...waiting,
        phase: "requested",
        started,
        ...(page.documentId ? { desktopDocumentId: page.documentId } : {}),
      };
      await write(id, requested);
      const allowed = await downloadPreferences(portal, id, url, pendingRun);
      if (
        !allowed ||
        (allowed.downloadAfterFlow !== false &&
          pendingRun?.desktopDocumentId !== page.documentId)
      ) {
        if ((await currentUrl(id)) === url) await write(id, waiting);
        return;
      }
      const action =
        allowed.pauseDownloadWhenInactive === false
          ? "download-in-background"
          : "download";
      await chrome.alarms.create(downloadAlarm(id), {
        when: started + downloadTimeout,
      });
      const download = await result(
        id,
        inspectPortal,
        [portal, url, action],
        page.documentId,
      );
      if (download?.result === "paused") {
        await write(id, waiting);
        await chrome.alarms.clear(downloadAlarm(id));
      }
      if (download?.result === "unknown") {
        await write(id, { ...requested, phase: "stopped" });
        await chrome.alarms.clear(downloadAlarm(id));
      }
    });
  }

  async function recoverMissingDownload(
    portal: Portal,
    id: number,
    url: string,
    run: Run,
  ) {
    const { started } = run;
    if (
      started === undefined ||
      !run.desktopDocumentId ||
      !(await stillEnabled(portal, id, url)) ||
      (await loadRdpPreferences()).autoDownload === false
    )
      return;
    const documentId =
      portalAddress(url)?.pathname === portal.path
        ? run.desktopDocumentId
        : undefined;
    if (
      documentId &&
      !(await result(id, inspectPortal, [portal, url, "identify"], documentId))
    )
      return;
    if ((await remoteDesktopIsActive()) === true) return;
    const items = await chrome.downloads.search({
      startedAfter: new Date(started).toISOString(),
      startedBefore: new Date(started + downloadTimeout).toISOString(),
    });
    // A transfer may not have its final filename yet.
    if (items.some((item) => isPortalDownload(item, portal, started))) return;
    const latest = await readRdpRun(id);
    if (
      latest?.phase !== "requested" ||
      latest.started !== started ||
      !(await stillEnabled(portal, id, url)) ||
      (await loadRdpPreferences()).autoDownload === false
    )
      return;
    await recoverStalledRun(portal, id, url, run, documentId);
  }

  function watchDownloads() {
    downloadScope.dispose();
    const downloads = (chrome as Partial<typeof chrome>).downloads;
    if (!downloads) return;
    downloadScope.listen(downloads.onChanged, (delta) => {
      if (
        delta.state?.current !== "complete" &&
        delta.state?.current !== "interrupted"
      )
        return;
      const finalPhase =
        delta.state.current === "complete" ? "downloaded" : "stopped";
      void serializeDownload(async () => {
        const { enabled, portal } = await prefs;
        if (!enabled || !portal) return;
        const [item] = await downloads.search({ id: delta.id });
        if (!item) return;
        for (const [key, value] of storedRuns(
          await chrome.storage.session.get(null),
        )) {
          const run = value as Run | undefined;
          if (
            run?.phase === "requested" &&
            run.started !== undefined &&
            isExpectedDownload(item, portal, run.started)
          ) {
            await chrome.storage.session.set({
              [key]: { ...run, phase: finalPhase },
            });
            await chrome.alarms.clear(
              downloadAlarm(Number(key.slice(runPrefix.length))),
            );
          }
        }
      }).catch(() => {});
    });
  }

  function queuePage(id: number, url: string) {
    const previous = jobs.get(id) ?? Promise.resolve();
    const next = previous.then(() => handlePage(id, url)).catch(() => {});
    jobs.set(id, next);
    void next.then(() => {
      if (jobs.get(id) === next) jobs.delete(id);
    });
  }
  scope.listen(chrome.alarms.onAlarm, (alarm) => {
    const prefix = [alarmPrefix, signInAlarmPrefix].find((name) =>
      alarm.name.startsWith(name),
    );
    if (!prefix) return;
    const id = Number(alarm.name.slice(prefix.length));
    void (async () => {
      const { portal } = await prefs;
      const url = await currentUrl(id);
      const address = url && portalAddress(url);
      if (
        url &&
        address &&
        portal &&
        (prefix === alarmPrefix
          ? address.origin === portal.origin
          : (address.origin === portal.origin &&
              address.pathname === "/my.policy") ||
            isMicrosoftSignIn(address))
      )
        queuePage(id, url);
    })().catch(() => {});
  });
  async function resumeActivePage(tabId?: number) {
    const { enabled, portal, policyOrigin } = await prefs;
    if (!enabled || (!portal && !policyOrigin)) return;
    await restored;
    const tab =
      tabId === undefined
        ? (
            await chrome.tabs.query({ active: true, lastFocusedWindow: true })
          )[0]
        : await chrome.tabs.get(tabId);
    if (!tab?.id || !tab.url || tab.status !== "complete") return;
    const address = portalAddress(tab.url);
    if (
      address &&
      (address.origin === portal?.origin ||
        (address.origin === policyOrigin &&
          address.pathname === "/my.policy") ||
        (isMicrosoftSignIn(address) && ownedTabs.has(tab.id)))
    ) {
      await jobs.get(tab.id);
      if (
        !jobs.has(tab.id) &&
        (await focusedPage(tab.id, tab.url)) &&
        !jobs.has(tab.id)
      )
        queuePage(tab.id, tab.url);
    }
  }
  scope.listen(chrome.tabs.onUpdated, (id, change, tab) => {
    if (
      change.status !== "complete" ||
      !tab.url ||
      (settings &&
        (!settings.enabled || (!settings.portal && !settings.policyOrigin)))
    )
      return;
    queuePage(id, tab.url);
  });
  scope.listen(chrome.tabs.onActivated, ({ tabId }) => {
    if (settings?.enabled !== false)
      void resumeActivePage(tabId).catch(() => {});
  });
  scope.listen(chrome.windows.onFocusChanged, (windowId) => {
    if (
      windowId !== chrome.windows.WINDOW_ID_NONE &&
      settings?.enabled !== false
    )
      void resumeActivePage().catch(() => {});
  });
  scope.listen(chrome.tabs.onRemoved, (id) => {
    if (settings && !settings.portal) return;
    void (jobs.get(id) ?? restored)
      .then(async () => {
        if (ownedTabs.has(id)) await clear(id);
      })
      .catch(() => {});
  });
  scope.listen(chrome.storage.onChanged, (changes, area) => {
    const change = changes[preferenceKey];
    if (area !== "local" || !change) return;
    const previous = readPreferences(change.oldValue);
    const next = readPreferences(change.newValue);
    const samePortal =
      previous.enabled &&
      next.enabled &&
      previous.policyOrigin === next.policyOrigin &&
      previous.portal?.origin === next.portal?.origin &&
      previous.portal?.path === next.portal?.path &&
      previous.portal?.desktop === next.portal?.desktop &&
      previous.portal?.account === next.portal?.account;
    prefs = (async () => {
      await restored;
      if (samePortal) return configured();
      const keys = storedRuns(await chrome.storage.session.get(null)).map(
        ([key]) => key,
      );
      if (keys.length) await chrome.storage.session.remove(keys);
      await Promise.all(
        keys.flatMap((key) => {
          const id = Number(key.slice(runPrefix.length));
          return [
            chrome.alarms.clear(downloadAlarm(id)),
            chrome.alarms.clear(signInAlarm(id)),
          ];
        }),
      );
      ownedTabs.clear();
      return configured();
    })().catch(() => ({ enabled: false }));
    if (
      samePortal &&
      ((next.nativeAutofill && !previous.nativeAutofill) ||
        (next.preferSecurityKey && !previous.preferSecurityKey))
    )
      void resumeActivePage().catch(() => {});
  });
  scope.listen(chrome.permissions.onAdded, watchDownloads);
  scope.listen(chrome.permissions.onRemoved, watchDownloads);
  watchDownloads();
}
