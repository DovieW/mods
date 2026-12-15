const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const portal = "https://remote.test";
const microsoft = "https://login.microsoftonline.com";
const preferenceKey = "mods.rdp.preferences";
const webtop = "/vdesk/webtop.eui";
const launch = "/f5vdi/rdp/launch/Common/test-desktop";

(async () => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), "mods-rdp-"));
  const extension = path.join(fixture, "extension");
  const profile = path.join(fixture, "profile");
  await fs.cp(
    path.resolve(process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3"),
    extension,
    { recursive: true },
  );
  const manifestFile = path.join(extension, "manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
  manifest.host_permissions = [portal + "/*", microsoft + "/*"];
  manifest.permissions.push("downloads", "nativeMessaging");
  manifest.optional_permissions = manifest.optional_permissions.filter(
    (permission) => !["downloads", "nativeMessaging"].includes(permission),
  );
  await fs.writeFile(manifestFile, JSON.stringify(manifest));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    ignoreHTTPSErrors: true,
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
    ],
  });
  try {
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent("serviceworker"));
    const id = new URL(worker.url()).host;
    let requests = 0;
    let silentLaunches = 0;
    let restarts = 0;
    let signIns = 0;
    let recoverySubmits = 0;
    await context.route(portal + "/**", async (route) => {
      const { pathname, search } = new URL(route.request().url());
      const posted = route.request().method() === "POST";
      if (
        pathname === "/my.policy" &&
        search === "?autofill-recovery" &&
        posted
      ) {
        recoverySubmits++;
        return route.fulfill({
          contentType: "text/html",
          body: `<script>location.replace("${microsoft}/fixture/recovery");</script>`,
        });
      }
      if (pathname === "/my.policy" && search === "?cached" && posted)
        return route.fulfill({
          contentType: "text/html",
          body: `<script>location.replace("${webtop}");</script>`,
        });
      if (
        pathname === "/my.policy" &&
        (search === "?autofill" ||
          search === "?autofill-cached" ||
          search === "?autofill-recovery" ||
          posted)
      ) {
        if (route.request().method() === "POST") signIns++;
        return route.fulfill({
          contentType: "text/html",
          body: `<h1>Secure Logon for F5 Networks</h1>
            <form method="post" action="/my.policy${search === "?autofill-cached" ? "?cached" : search === "?autofill-recovery" ? search : ""}">
              <label>Username <input name="username"></label>
              <label>Password <input type="password" name="password"></label>
              <input type="submit" value="Logon">
            </form>
            <script>
              setTimeout(() => {
                for (const field of document.querySelectorAll("input:not([type=submit])")) {
                  field.value = "fixture";
                  field.dispatchEvent(new Event("input", { bubbles: true }));
                }
              }, 400);
            </script>`,
        });
      }
      if (pathname === launch && search !== "?ok")
        return route.fulfill({ status: 403, body: "" });
      if (pathname === "/accept")
        return route.fulfill({
          contentType: "text/html",
          body: `<script>location.replace("${microsoft}/fixture");</script>`,
        });
      if (pathname === "/desktop.rdp") {
        requests++;
        return route.fulfill({
          headers: {
            "content-type": "application/octet-stream",
            "content-disposition": 'attachment; filename="desktop.rdp"',
          },
          body: "fixture RDP file",
        });
      }
      if (pathname === "/silent-launch") {
        silentLaunches++;
        return route.fulfill({ status: 204 });
      }
      if (pathname === "/") {
        restarts++;
        return route.fulfill({
          contentType: "text/html",
          body: '<script>location.replace("/my.policy");</script>',
        });
      }
      const pages = {
        "/vdesk/hangup.php3": "<h1>Your session is finished.</h1>",
        "/my.logout.php3": `<h1>Your session could not be established.</h1>
          <p>${search.includes("unexpected") ? "Access denied." : "Access policy configuration has changed on gateway. Please login again to comply with new access policy configuration."}</p>`,
        "/my.policy": `<p>${search === "?different" ? "Updated policy" : "For authorized users only. Your activities may be monitored. You consent to such monitoring."}</p>
          <a href="/accept">I Accept</a><a href="/">I Don't Accept</a>`,
        [webtop]:
          search === "?missing"
            ? "<h1>Applications and Links</h1>"
            : search === "?ambiguous"
              ? '<a href="/desktop.rdp">Work Desktop</a><a href="/desktop.rdp">Work Desktop</a>'
              : `<a href="/vdesk/hangup.php3">Logout</a><main id="desktop"></main><script>
                setTimeout(() => {
                  const favorite = document.createElement("span");
                  favorite.id = "/Common/test-desktop";
                  favorite.className = "favorite";
                  favorite.innerHTML = '<span class="caption"><span>Work Desktop</span></span>';
                  favorite.addEventListener("click", () => {
                    location.href = "${search === "?stale" ? "/silent-launch" : "/desktop.rdp"}";
                  });
                  document.getElementById("desktop").append(favorite);
                }, 180);
              </script>`,
      };
      await route.fulfill({
        contentType: "text/html",
        body: pages[pathname] || "Unknown",
      });
    });
    await context.route(microsoft + "/fixture", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<h1>Pick an account</h1>
          <button onclick="document.body.textContent = 'Wrong account'">personal@example.test</button>
          <div role="button" onclick="document.getElementById('next').hidden = false"><span>work@example.test</span></div>
          <a id="next" hidden href="${portal}${webtop}">Finish manual sign-in</a>`,
      }),
    );
    await context.route(microsoft + "/check-*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: route.request().url().endsWith("-interactive")
          ? '<h1>Enter password</h1><input type="password"><button>Sign in</button>'
          : "<main>Please wait…</main>",
      }),
    );

    await context.route(microsoft + "/fixture/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<h1 id="loginHeader">Sign in</h1><main></main><script>
          const main = document.querySelector("main");
          const keyOnPassword = location.pathname === "/fixture/key/saml2";
          function stage(password) {
            document.getElementById("loginHeader").textContent = password ? "Enter password" : "Sign in";
            main.innerHTML = password ? '<div hidden><input id="i0118" type="password" name="passwd"><input id="idSIButton9" type="submit" value="Next"></div><input id="i0118" type="password" name="passwd"><input id="idSIButton9" type="submit" value="Sign in">' :
              '<input id="i0116" type="email" name="loginfmt"><input id="idSIButton9" type="submit" value="Next">';
            main.querySelector(":scope > #idSIButton9").onclick = () => {
              if (!password) {
                if (keyOnPassword) setTimeout(() => stage(true), 250);
                else stage(true);
                return;
              }
              document.getElementById("loginHeader").textContent = "Verify your identity";
              main.innerHTML = '<input name="otp"><button>Verify</button><button id="other-way">Sign in another way</button>';
              document.getElementById("other-way").onclick = () => {
                setTimeout(() => {
                  main.innerHTML = '<button>Use a code</button><button id="security-key">Use a security key</button>';
                  document.getElementById("security-key").onclick = () => {
                    document.body.dataset.keyChoices = String(Number(document.body.dataset.keyChoices || 0) + 1);
                  };
                }, 100);
              };
            };
            if (password && keyOnPassword) {
              const key = document.createElement("a");
              key.href = "#security-key";
              key.textContent = "Use your face, fingerprint, PIN, or security key instead";
              key.onclick = (event) => {
                event.preventDefault();
                document.body.dataset.keyChoices = String(Number(document.body.dataset.keyChoices || 0) + 1);
              };
              main.append(key);
            }
          }
          stage(false);
        </script>`,
      }),
    );
    await context.route(microsoft + "/fixture/recovery", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<h1>Microsoft sign-in</h1>
          <a data-recovery-attempt="${recoverySubmits}" href="${portal}/my.policy?autofill-recovery">Complete sign-in</a>`,
      }),
    );

    const popup = await context.newPage();
    await popup.goto(
      `chrome-extension://${id}/options.html#RDP%20download%20helper`,
    );
    const toggle = popup.getByRole("checkbox", {
      name: "Enable RDP download helper",
    });
    await toggle.waitFor();
    assert.equal(await toggle.isChecked(), true);
    const automatic = popup.getByRole("checkbox", {
      name: "Automatically download the RDP file",
    });
    const onlyAfterFlow = popup.getByRole("checkbox", {
      name: "Only download after reaching the desktop page through the F5 flow",
    });
    const pauseInactive = popup.getByRole("checkbox", {
      name: "Wait until the portal tab is active before downloading",
    });
    for (const option of [automatic, onlyAfterFlow, pauseInactive])
      assert.equal(await option.isChecked(), true);

    async function phaseFor(url, phase) {
      return worker.evaluate(
        async ({ url, phase }) => {
          const [tab] = (await chrome.tabs.query({})).filter(
            (tab) => tab.url === url,
          );
          const key = "mods.rdp.run." + tab?.id;
          return (await chrome.storage.session.get(key))[key]?.phase === phase;
        },
        { url, phase },
      );
    }
    const portalUrl = popup.getByRole("textbox", { name: "F5 portal URL" });
    assert.equal(await portalUrl.inputValue(), "");
    await portalUrl.fill("http://remote.test");
    const desktopTile = popup.getByRole("textbox", {
      name: "F5 desktop tile name",
    });
    assert.equal(
      await desktopTile.getAttribute("aria-describedby"),
      "rdp-desktop-tile-help",
    );
    await desktopTile.fill("Work Desktop");
    await popup
      .getByRole("textbox", { name: "Microsoft work email (optional)" })
      .fill("work@example.test");
    const savePortal = popup.getByRole("button", { name: "Save this portal" });
    await savePortal.click();
    await popup
      .getByRole("alert")
      .getByText(/HTTPS address/)
      .waitFor();
    assert.equal(
      await worker.evaluate(
        async (key) => (await chrome.storage.local.get(key))[key]?.portal,
        preferenceKey,
      ),
      undefined,
    );
    await portalUrl.fill(portal);
    await savePortal.click();
    await popup.getByRole("status").getByText("Portal saved.").waitFor();
    assert.deepEqual(
      await worker.evaluate(
        async (key) => (await chrome.storage.local.get(key))[key].portal,
        preferenceKey,
      ),
      {
        origin: portal,
        path: webtop,
        desktop: "Work Desktop",
        account: "work@example.test",
      },
    );
    await popup
      .getByRole("checkbox", {
        name: "Prefer a security key for Microsoft sign-in",
      })
      .click();
    await popup.waitForFunction(async (key) => {
      return (
        (await chrome.storage.local.get(key))[key]?.preferSecurityKey === true
      );
    }, preferenceKey);
    await popup.reload();
    await popup
      .getByRole("checkbox", {
        name: "Prefer a security key for Microsoft sign-in",
      })
      .waitFor();
    assert.equal(await portalUrl.inputValue(), portal);
    assert.equal(restarts, 0);
    await toggle.click();
    await popup.waitForFunction(async (key) => {
      return (await chrome.storage.local.get(key))[key]?.enabled === false;
    }, preferenceKey);
    await worker.evaluate(
      ({ key, origin, pathname }) =>
        chrome.storage.local.set({
          [key]: {
            enabled: false,
            portal: {
              origin,
              path: pathname,
              desktop: "Work Desktop",
              account: "work@example.test",
            },
          },
        }),
      { key: preferenceKey, origin: portal, pathname: webtop },
    );

    const page = await context.newPage();
    await page.goto(portal + webtop);
    await page.getByText("Work Desktop", { exact: true }).waitFor();
    assert.equal(requests, 0);
    await popup.bringToFront();
    await toggle.click();
    await popup.waitForFunction(async (key) => {
      return (await chrome.storage.local.get(key))[key]?.enabled === true;
    }, preferenceKey);

    const recovery = await context.newPage();
    await recovery.goto(portal + "/vdesk/hangup.php3").catch((error) => {
      if (!String(error).includes("interrupted")) throw error;
    });
    await recovery.waitForURL(portal + "/my.policy");
    assert.equal(restarts, 1);
    await recovery.getByRole("link", { name: "I Accept" }).click();
    await recovery.waitForURL(microsoft + "/fixture");
    assert.equal(requests, 0);
    const completed = recovery.waitForEvent("download", { timeout: 8000 });
    await recovery.getByRole("link", { name: "Finish manual sign-in" }).click();
    const download = await completed;
    assert.equal(download.suggestedFilename(), "desktop.rdp");
    assert.equal(await download.failure(), null);

    await popup.waitForFunction(async () => {
      const entries = Object.entries(await chrome.storage.session.get(null));
      return entries.some(
        ([key, value]) =>
          key.startsWith("mods.rdp.run.") && value.phase === "downloaded",
      );
    });
    await recovery.reload();
    await recovery.getByText("Work Desktop", { exact: true }).waitFor();
    assert.equal(requests, 1);
    await recovery.getByRole("link", { name: "Logout" }).click();
    await recovery.waitForURL(portal + "/my.policy", { timeout: 5000 });
    assert.equal(restarts, 2);
    await popup.bringToFront();
    await recovery.goto(portal + "/vdesk/hangup.php3");
    await recovery.getByText("Your session is finished.").waitFor();
    assert.equal(restarts, 2);
    await recovery.bringToFront();
    await recovery.waitForURL(portal + "/my.policy", { timeout: 5000 });
    assert.equal(restarts, 3);
    await recovery.close();

    const ambiguous = await context.newPage();
    const ambiguousEntry = portal + "/my.policy?ambiguous";
    await ambiguous.goto(ambiguousEntry);
    await until(() => phaseFor(ambiguousEntry, "waiting"));
    await ambiguous.goto(portal + webtop + "?ambiguous");
    await popup.waitForFunction(
      async () => {
        const entries = Object.entries(await chrome.storage.session.get(null));
        return entries.some(
          ([key, value]) =>
            key.startsWith("mods.rdp.run.") && value.phase === "stopped",
        );
      },
      undefined,
      { timeout: 15_000 },
    );
    assert.equal(requests, 1);
    const denied = await context.newPage();
    await denied.goto(portal + launch + "?ok");
    assert.equal(await denied.locator("body").innerText(), "Unknown");
    assert.equal(restarts, 3);
    for (const count of [4, 5]) {
      const restarted = denied.waitForResponse(portal + "/", {
        timeout: 5000,
      });
      await denied.goto(portal + launch).catch((error) => {
        if (!/ERR_HTTP_RESPONSE_CODE_FAILURE|interrupted/.test(String(error)))
          throw error;
      });
      await restarted;
      await denied.waitForURL(portal + "/my.policy", { timeout: 5000 });
      assert.equal(restarts, count);
    }
    await denied.getByRole("link", { name: "I Accept" }).click();
    const reauthenticated = denied.waitForEvent("download", { timeout: 8000 });
    await denied.getByRole("link", { name: "Finish manual sign-in" }).click();
    assert.equal(await (await reauthenticated).failure(), null);
    assert.equal(requests, 2);
    await denied.close();

    const policyChanged = await context.newPage();
    await popup.bringToFront();
    await policyChanged.goto(portal + "/my.logout.php3?errorcode=22");
    await policyChanged
      .getByText("Your session could not be established.")
      .waitFor();
    assert.equal(restarts, 5);
    await policyChanged.bringToFront();
    await policyChanged.waitForURL(portal + "/my.policy", { timeout: 5000 });
    assert.equal(restarts, 6);
    for (const search of ["?errorcode=23", "?errorcode=22&unexpected"]) {
      await policyChanged.goto(portal + "/my.logout.php3" + search);
      await policyChanged
        .getByText("Your session could not be established.")
        .waitFor();
      assert.equal(restarts, 6);
    }
    await policyChanged.close();
    await worker.evaluate(
      async ({ key, origin, pathname }) => {
        await chrome.storage.local.set({
          [key]: {
            enabled: true,
            policyOrigin: origin,
            autoSubmitF5: true,
            portal: { origin, path: pathname, desktop: "Work Desktop" },
          },
        });
      },
      { key: preferenceKey, origin: portal, pathname: webtop },
    );
    const cached = await context.newPage();
    await popup.bringToFront();
    await cached.goto(portal + "/my.policy?autofill-cached");
    await cached.getByText("Secure Logon for F5 Networks").waitFor();
    assert.equal(requests, 2);
    const cachedDownload = cached.waitForEvent("download", { timeout: 8000 });
    await cached.bringToFront();
    assert.equal(await (await cachedDownload).failure(), null);
    assert.equal(requests, 3);
    await cached.close();
    const filled = await context.newPage();
    await filled.goto(portal + "/my.policy?autofill");
    await filled.waitForURL(portal + "/my.policy", { timeout: 6_000 });
    await filled.waitForFunction(
      () => document.querySelector('input[type="password"]').value !== "",
    );
    assert.equal(
      signIns,
      1,
      "A second filled F5 form must not be submitted in the same run",
    );
    const retry = await context.newPage();
    const recoveryForm = portal + "/my.policy?autofill-recovery";
    await retry.goto(recoveryForm);
    await retry.bringToFront();
    for (const attempt of [1, 2]) {
      // Both redirects use the same address. Wait for each new document.
      const complete = retry.locator(`[data-recovery-attempt="${attempt}"]`);
      await complete.waitFor();
      assert.equal(recoverySubmits, attempt);
      if (attempt === 1) {
        // A real sign-in keeps this page open long enough for the helper
        // to observe the Microsoft stage before the user returns to F5.
        await popup.waitForFunction(
          async (address) => {
            const [tab] = await chrome.tabs.query({ url: address });
            if (tab?.id === undefined) return false;
            const key = `mods.rdp.run.${tab.id}`;
            const stored = await chrome.storage.session.get(key);
            return stored[key]?.f5Recovery === "microsoft-visited";
          },
          microsoft + "/fixture/recovery",
          { polling: 50 },
        );
      }
      // Simulate Microsoft's redirect back to the portal.
      await retry.goto(recoveryForm, { waitUntil: "domcontentloaded" });
      await retry.bringToFront();
    }
    await retry.waitForURL(recoveryForm, { waitUntil: "domcontentloaded" });
    await retry.locator('input[type="password"]').waitFor({ state: "visible" });
    await retry.waitForFunction(
      () => document.querySelector('input[type="password"]').value !== "",
    );
    await popup.bringToFront();
    await retry.bringToFront();
    assert.equal(recoverySubmits, 2, "F5 must not enter a sign-in loop");
    await retry.close();
    await worker.evaluate(
      async ({ key, origin, pathname }) => {
        await chrome.storage.local.set({
          [key]: {
            enabled: true,
            policyOrigin: origin,
            nativeAutofill: false,
            portal: {
              origin,
              path: pathname,
              desktop: "Work Desktop",
              account: "work@example.test",
            },
          },
        });
        const executeScript = chrome.scripting.executeScript.bind(
          chrome.scripting,
        );
        chrome.scripting.executeScript = async (injection) => {
          const results = await executeScript(injection);
          if (
            injection.args?.[3] === "submit" &&
            injection.args[2]?.[0] === "username"
          )
            return [];
          return results;
        };
        chrome.runtime.sendNativeMessage = async (host, message) => {
          if (
            host !== "com.doview.browser_mods" ||
            message.action !== "bitwarden-autofill-alt-b"
          )
            return { ok: false };
          const [tab] = await chrome.tabs.query({
            active: true,
            lastFocusedWindow: true,
          });
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => {
              const field = document.activeElement;
              if (!["i0116", "i0118"].includes(field.id))
                throw Error("Unexpected focus");
              document.body.dataset.nativeCalls = String(
                Number(document.body.dataset.nativeCalls || 0) + 1,
              );
              setTimeout(
                () => {
                  field.value =
                    field.id === "i0116" ? "work@example.test" : "fixture";
                  field.dispatchEvent(new Event("input", { bubbles: true }));
                },
                field.id === "i0116" ? 600 : 0,
              );
            },
          });
          return { ok: true };
        };
      },
      { key: preferenceKey, origin: portal, pathname: webtop },
    );
    const helper = await context.newPage();
    await helper.bringToFront();
    await helper.goto(portal + "/my.policy?different");
    await helper.getByText("Updated policy").waitFor();
    await helper.goto(microsoft + "/fixture/saml2");
    await helper.getByText("Sign in", { exact: true }).waitFor();
    await popup.bringToFront();
    await worker.evaluate(async (key) => {
      const previous = (await chrome.storage.local.get(key))[key];
      await chrome.storage.local.set({
        [key]: { ...previous, nativeAutofill: true },
      });
    }, preferenceKey);
    assert.equal(
      await helper.locator("body").getAttribute("data-native-calls"),
      null,
    );
    await helper.bringToFront();
    await helper.waitForFunction(
      () => document.body.dataset.nativeCalls === "1",
    );
    await popup.bringToFront();
    await helper.waitForFunction(() =>
      Boolean(document.querySelector("#i0116").value),
    );
    assert.equal(await helper.getByText("Sign in", { exact: true }).count(), 1);
    await helper.bringToFront();
    await helper.getByText("Verify your identity").waitFor({ timeout: 12000 });
    assert.equal(
      await helper.locator("body").getAttribute("data-native-calls"),
      "2",
    );
    assert.equal(await helper.locator('input[name="otp"]').inputValue(), "");
    const signInTrace = await worker.evaluate(async (host) => {
      const tabs = await chrome.tabs.query({ url: host + "/fixture/saml2" });
      const key = "mods.rdp.run." + tabs[0].id;
      const run = (await chrome.storage.session.get(key))[key];
      return { status: run.microsoftStatus, stages: run.microsoftShortcuts };
    }, microsoft);
    assert.deepEqual(signInTrace, {
      status: "submitting",
      stages: ["username", "password"],
    });
    assert.equal(
      await helper.locator("body").getAttribute("data-key-choices"),
      null,
    );
    await worker.evaluate(async (key) => {
      const previous = (await chrome.storage.local.get(key))[key];
      await chrome.storage.local.set({
        [key]: { ...previous, preferSecurityKey: true },
      });
    }, preferenceKey);
    await helper.waitForFunction(
      () => document.body.dataset.keyChoices === "1",
    );
    await popup.bringToFront();
    await helper.bringToFront();
    await helper.getByRole("button", { name: "Use a security key" }).waitFor();
    assert.equal(
      await helper.locator("body").getAttribute("data-key-choices"),
      "1",
    );
    const keySignIn = await context.newPage();
    await keySignIn.goto(portal + "/my.policy?different");
    await keySignIn.getByText("Updated policy").waitFor();
    await keySignIn.goto(microsoft + "/fixture/key/saml2");
    await keySignIn.waitForFunction(
      () => document.body.dataset.keyChoices === "1",
    );
    assert.equal(
      await keySignIn.locator("body").getAttribute("data-native-calls"),
      "1",
    );
    assert.equal(
      await keySignIn.locator("input#i0118:visible").inputValue(),
      "",
    );
    await keySignIn.close();
    await worker.evaluate(
      ({ key, origin }) =>
        chrome.storage.local.set({
          [key]: { enabled: true, policyOrigin: origin },
        }),
      { key: preferenceKey, origin: portal },
    );
    const policy = await context.newPage();
    await policy.goto(portal + "/my.policy?different");
    await policy.getByText("Updated policy").waitFor();
    await policy.goto(portal + "/my.policy").catch((error) => {
      if (!String(error).includes("interrupted")) throw error;
    });
    await policy.waitForURL(microsoft + "/fixture");
    assert.equal(
      await policy
        .getByRole("link", { name: "Finish manual sign-in" })
        .isVisible(),
      false,
    );
    assert.equal(requests, 3);

    await worker.evaluate(
      async ({ key, origin, pathname }) => {
        globalThis.rdpStatusFixture = { active: true, checks: 0 };
        chrome.runtime.sendNativeMessage = async (host, message) => {
          if (
            host !== "com.doview.browser_mods" ||
            message.action !== "rdp-session-status" ||
            Object.keys(message).length !== 1
          )
            throw Error("Unexpected native request in session status fixture");
          const status = globalThis.rdpStatusFixture;
          status.checks++;
          return { ok: true, active: status.active };
        };
        await chrome.storage.local.set({
          [key]: {
            enabled: true,
            downloadAfterFlow: false,
            portal: { origin, path: pathname, desktop: "Work Desktop" },
          },
        });
      },
      { key: preferenceKey, origin: portal, pathname: webtop },
    );
    const alreadyConnected = await context.newPage();
    await alreadyConnected.bringToFront();
    await alreadyConnected.goto(portal + webtop);
    const connectedTab = () =>
      worker.evaluate(async () => {
        const entries = Object.entries(await chrome.storage.session.get(null));
        const entry = entries.find(
          ([key, run]) =>
            key.startsWith("mods.rdp.run.") && run?.phase === "connected",
        );
        return entry
          ? Number(entry[0].slice("mods.rdp.run.".length))
          : undefined;
      });
    async function until(read) {
      for (let attempt = 0; attempt < 100; attempt++) {
        const observed = await read();
        if (observed) return observed;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw Error("Session check did not run on the active portal tab");
    }
    const portalId = await until(connectedTab);
    assert.equal(requests, 3);
    const parkedId = await worker.evaluate(async (portalId) => {
      const { windowId } = await chrome.tabs.get(portalId);
      const parked = await chrome.tabs.create({ windowId, active: true });
      return parked.id;
    }, portalId);
    const activate = (id) =>
      worker.evaluate((id) => chrome.tabs.update(id, { active: true }), id);
    const before = await worker.evaluate(
      () => globalThis.rdpStatusFixture.checks,
    );
    await activate(portalId);
    const checks = () =>
      worker.evaluate(() => globalThis.rdpStatusFixture.checks);
    await until(async () => (await checks()) > before);
    assert.equal(requests, 3);

    await activate(parkedId);
    await worker.evaluate(() => {
      globalThis.rdpStatusFixture.active = false;
    });
    const afterDisconnect = alreadyConnected.waitForEvent("download", {
      timeout: 8_000,
    });
    await activate(portalId);
    assert.equal(await (await afterDisconnect).failure(), null);
    assert.equal(requests, 4);
    await alreadyConnected.close();
    await popup.reload();
    async function setOption(locator, key, checked) {
      await popup.bringToFront();
      if ((await locator.isChecked()) !== checked) await locator.click();
      await popup.waitForFunction(
        async ({ preferenceKey, key, checked }) =>
          ((await chrome.storage.local.get(preferenceKey))[preferenceKey]?.[
            key
          ] !==
            false) ===
          checked,
        { preferenceKey, key, checked },
      );
    }
    await setOption(onlyAfterFlow, "downloadAfterFlow", true);
    const existing = await context.newPage();
    await existing.goto(portal + webtop + "?already-open");
    await existing.getByText("Work Desktop", { exact: true }).waitFor();
    await activate(parkedId);
    const beforeExisting = await checks();
    await existing.bringToFront();
    await existing.waitForTimeout(350);
    assert.equal(await checks(), beforeExisting);
    assert.equal(requests, 4);
    await existing.close();

    async function startPortal(token) {
      const tab = await context.newPage();
      await tab.bringToFront();
      const entry = portal + "/my.policy?" + token;
      await tab.goto(entry);
      await until(() => phaseFor(entry, "waiting"));
      return tab;
    }
    await setOption(automatic, "autoDownload", false);
    assert.equal(await onlyAfterFlow.isEnabled(), false);
    assert.equal(await pauseInactive.isEnabled(), false);
    const manualOnly = await startPortal("manual-only");
    await manualOnly.goto(portal + webtop + "?manual-only");
    await manualOnly.getByText("Work Desktop", { exact: true }).waitFor();
    await manualOnly.waitForTimeout(350);
    assert.equal(requests, 4);
    await manualOnly.close();

    await setOption(automatic, "autoDownload", true);
    const paused = await startPortal("paused");
    await activate(parkedId);
    const pausedDesktop = portal + webtop + "?paused";
    await paused.goto(pausedDesktop);
    await until(() => phaseFor(pausedDesktop, "ready"));
    assert.equal(requests, 4);
    const resumed = paused.waitForEvent("download", { timeout: 8000 });
    await paused.bringToFront();
    assert.equal(await (await resumed).failure(), null);
    assert.equal(requests, 5);
    await paused.close();

    await setOption(pauseInactive, "pauseDownloadWhenInactive", false);
    const background = await startPortal("background");
    await activate(parkedId);
    const backgroundDownload = background.waitForEvent("download", {
      timeout: 8000,
    });
    await background.goto(portal + webtop + "?background");
    assert.equal(await (await backgroundDownload).failure(), null);
    assert.equal(requests, 6);
    await background.close();

    await setOption(pauseInactive, "pauseDownloadWhenInactive", true);
    await worker.evaluate(() => chrome.downloads.erase({}));
    async function expireRequest(url, state = "requested") {
      await until(() => phaseFor(url, state));
      return worker.evaluate(
        async ({ url, state }) => {
          const tab = (await chrome.tabs.query({})).find(
            (tab) => tab.url === url,
          );
          const key = "mods.rdp.run." + tab.id;
          const { [key]: run } = await chrome.storage.session.get(key);
          const alarm = "rdp-download:" + tab.id;
          if (state === "requested") {
            const pending = await chrome.alarms.get(alarm);
            if (!pending || pending.scheduledTime !== run.started + 60_000)
              throw Error("Expected a one-shot download deadline");
            await chrome.alarms.clear(alarm);
          }
          await chrome.storage.session.set({
            [key]: { ...run, started: Date.now() - 61_000 },
          });
          return tab.id;
        },
        { url, state },
      );
    }
    const staleUrl = portal + webtop + "?stale";
    const stale = await startPortal("stale-launch");
    await stale.goto(staleUrl);
    await until(() => silentLaunches === 1);
    await expireRequest(staleUrl);
    await activate(parkedId);
    const beforeRestart = restarts;
    await stale.bringToFront();
    await stale.waitForURL(portal + "/my.policy");
    assert.equal(restarts, beforeRestart + 1);
    await stale.goto(staleUrl);
    await until(() => silentLaunches === 2);
    const staleId = await expireRequest(staleUrl);
    await worker.evaluate(
      (id) => chrome.alarms.create("rdp-download:" + id, { when: Date.now() }),
      staleId,
    );
    await until(() => phaseFor(staleUrl, "stopped"));
    assert.equal(restarts, beforeRestart + 1);
    assert.equal(requests, 6);
    await stale.close();

    const completedVisit = await startPortal("completed-visit");
    // Keep the real Chrome filename instead of Playwright's artifact UUID.
    const cdp = await context.newCDPSession(completedVisit);
    await cdp.send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: fixture,
      eventsEnabled: true,
    });
    const completedUrl = portal + webtop + "?completed-visit";
    const initialFile = completedVisit.waitForEvent("download");
    await completedVisit.goto(completedUrl);
    assert.equal(await (await initialFile).failure(), null);
    await expireRequest(completedUrl, "downloaded");
    await activate(parkedId);
    await completedVisit.bringToFront();
    await completedVisit.waitForURL(portal + "/my.policy");
    const freshFile = completedVisit.waitForEvent("download");
    await completedVisit.goto(portal + webtop + "?after-renewal");
    assert.equal(await (await freshFile).failure(), null);
    assert.equal(requests, 8);
    assert.equal(restarts, beforeRestart + 2);
    console.log(
      "PASS silent RDP launch recovery, one-retry limit, and a fresh download after returning to a stale portal visit",
    );
    await completedVisit.close();
    const beforePageFailures = restarts;
    const missing = await startPortal("missing-tile");
    await missing.goto(portal + webtop + "?missing");
    await missing.waitForURL(portal + "/my.policy", { timeout: 15_000 });
    await missing.close();

    const unfamiliar = await startPortal("unknown-state");
    await unfamiliar.goto(portal + "/gateway/unknown").catch((error) => {
      if (!String(error).includes("interrupted")) throw error;
    });
    await unfamiliar.waitForURL(portal + "/my.policy");
    await unfamiliar.goto(portal + "/gateway/unknown");
    await until(() => phaseFor(portal + "/gateway/unknown", "stopped"));
    await unfamiliar.close();

    const auth = await startPortal("microsoft-stall");
    const authTabId = await worker.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({})).find((tab) => tab.url === url);
      return tab.id;
    }, auth.url());
    async function waitForSignInWatch(url, previousDocument) {
      return until(() =>
        worker.evaluate(
          async ({ id, url, previousDocument }) => {
            if ((await chrome.tabs.get(id)).url !== url) return;
            const key = "mods.rdp.run." + id;
            const signIn = (await chrome.storage.session.get(key))[key]?.signIn;
            const alarm = await chrome.alarms.get("rdp-sign-in:" + id);
            if (
              signIn &&
              signIn.documentId !== previousDocument &&
              signIn.deadline > Date.now() &&
              alarm?.scheduledTime === signIn.deadline
            )
              return signIn.documentId;
          },
          { id: authTabId, url, previousDocument },
        ),
      );
    }
    async function expireSignIn(url, previousDocument) {
      await auth.goto(url);
      const documentId = await waitForSignInWatch(url, previousDocument);
      await worker.evaluate(async (id) => {
        const key = "mods.rdp.run." + id;
        const { [key]: run } = await chrome.storage.session.get(key);
        await chrome.storage.session.set({
          [key]: {
            ...run,
            signIn: { ...run.signIn, deadline: Date.now() - 1 },
          },
        });
        await chrome.alarms.create("rdp-sign-in:" + id, { when: Date.now() });
      }, authTabId);
      return documentId;
    }
    const initial = await waitForSignInWatch(auth.url());
    const prompt = await expireSignIn(
      microsoft + "/check-interactive",
      initial,
    );
    await until(() =>
      worker.evaluate(
        async (id) => !(await chrome.alarms.get("rdp-sign-in:" + id)),
        authTabId,
      ),
    );
    await auth.getByRole("heading", { name: "Enter password" }).waitFor();
    assert.equal(restarts, beforePageFailures + 2);
    const stalled = await expireSignIn(microsoft + "/check-stalled", prompt);
    const policyUrl = portal + "/my.policy";
    await auth.waitForURL(policyUrl);
    // The next document reuses the tab's alarm name. It can already be armed
    // when we observe the redirect, so verify the replacement watch directly.
    await waitForSignInWatch(policyUrl, stalled);
    assert.equal(restarts, beforePageFailures + 3);
    console.log(
      "PASS missing F5 tiles and unfamiliar portal pages restart once, and a stalled Microsoft page resets while a password prompt remains available",
    );
    console.log(
      "PASS RDP download switches, fresh visits, and background pause and resume",
    );
    console.log(
      "PASS RDP defaults, sign-in, foreground recovery, download deduplication, and active-session checks across tab activations",
    );
  } finally {
    await context.close();
    await fs.rm(fixture, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
