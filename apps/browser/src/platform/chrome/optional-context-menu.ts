import {
  editorProfile,
  readSettings,
  writeSettings,
} from "../storage/settings-profiles";

export function optionalContextMenu(
  key: string,
  item: chrome.contextMenus.CreateProperties & { id: string },
  extra: NonNullable<chrome.permissions.Permissions["permissions"]> = [],
) {
  const access: chrome.permissions.Permissions = {
    permissions: ["contextMenus", ...extra],
  };
  const menus = () =>
    chrome.contextMenus as typeof chrome.contextMenus | undefined;
  async function enabled() {
    const [stored, granted] = await Promise.all([
      readSettings("local", key, editorProfile()),
      chrome.permissions.contains(access),
    ]);
    return stored[key] === true && granted;
  }
  async function set(enabled: boolean) {
    if (enabled && !(await chrome.permissions.request(access)))
      throw Error("Allow context-menu access to turn this on.");
    await writeSettings("local", { [key]: enabled });
  }
  function register(
    run: (
      info: chrome.contextMenus.OnClickData,
      tab?: chrome.tabs.Tab,
    ) => Promise<void>,
  ) {
    let pending = Promise.resolve();
    let attached: chrome.events.Event<typeof click> | undefined;
    function click(
      info: chrome.contextMenus.OnClickData,
      tab?: chrome.tabs.Tab,
    ) {
      if (info.menuItemId === item.id)
        void enabled()
          .then(async (active) => {
            if (active) await run(info, tab);
          })
          .catch(() => {
            console.error("Browser Mods: Context-menu action failed.", item.id);
          });
    }
    function attach(api: typeof chrome.contextMenus) {
      if (api.onClicked !== attached) {
        attached?.removeListener(click);
        api.onClicked.addListener(click);
        attached = api.onClicked;
      }
    }
    function reconcile() {
      pending = pending
        .then(async () => {
          const api = menus();
          if (!api || !(await chrome.permissions.contains(access))) {
            attached?.removeListener(click);
            attached = undefined;
            return;
          }
          attach(api);
          await api.remove(item.id).catch(() => {});
          if (!(await enabled())) return;
          await new Promise<void>((resolve, reject) => {
            api.create(item, () => {
              if (chrome.runtime.lastError)
                reject(Error("Could not register context menu."));
              else resolve();
            });
          });
        })
        .catch(() => {
          console.error(
            "Browser Mods: Could not update the context menu.",
            item.id,
          );
        });
    }
    const existing = menus();
    if (existing) attach(existing);
    chrome.runtime.onStartup.addListener(reconcile);
    chrome.runtime.onInstalled.addListener(reconcile);
    chrome.storage.local.onChanged.addListener((changes) => {
      if (key in changes) reconcile();
    });
    const changed = ({ permissions }: chrome.permissions.Permissions) => {
      if (
        permissions?.some((permission) =>
          access.permissions?.includes(permission),
        )
      )
        reconcile();
    };
    chrome.permissions.onAdded.addListener(changed);
    chrome.permissions.onRemoved.addListener(changed);
  }
  return { enabled, set, register };
}
