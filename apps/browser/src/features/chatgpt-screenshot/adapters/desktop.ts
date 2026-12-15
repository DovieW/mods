export const desktopPermission: chrome.permissions.Permissions = {
  permissions: ["nativeMessaging"],
};

type DesktopRequest =
  | {
      action:
        | "chatgpt-status"
        | "chatgpt-track"
        | "chatgpt-untrack"
        | "chatgpt-web-status"
        | "chatgpt-web-focus"
        | "terminal-track"
        | "terminal-untrack";
    }
  | { action: "chatgpt-web-paste"; window: string; expiresAt: number }
  | {
      action:
        "chatgpt-recent" | "chatgpt-desktop-candidates" | "terminal-candidates";
      seconds: number;
    }
  | {
      action: "chatgpt-desktop-paste" | "terminal-paste";
      key: string;
      seconds: number;
      expiresAt: number;
      expectedAt: number;
    }
  | {
      action: "chatgpt-paste";
      seconds: number;
      expiresAt: number;
      expectedAt: number;
    };

const errors = {
  no_recent_chatgpt: "chatgpt_desktop_recent",
  focus_unconfirmed: "chatgpt_desktop_target",
  input_unavailable: "chatgpt_desktop_input",
  invalid_request: "chatgpt_desktop_upgrade",
  expired: "chatgpt_desktop_expired",
  target_unavailable: "chatgpt_desktop_target",
} as const;

type ErrorCode =
  | (typeof errors)[keyof typeof errors]
  | "chatgpt_desktop_access"
  | "chatgpt_desktop_host"
  | "chatgpt_desktop_unavailable";
type NativeCandidate = { key: string; at: number };

type Reply =
  | {
      ok: true;
      at?: number;
      canCompare?: boolean;
      window?: string;
      candidates?: NativeCandidate[];
    }
  | { ok: false; error: ErrorCode; retryable?: boolean };

function isCandidate(value: unknown): value is NativeCandidate {
  return (
    !!value &&
    typeof value === "object" &&
    "key" in value &&
    typeof value.key === "string" &&
    value.key.length <= 64 &&
    "at" in value &&
    typeof value.at === "number" &&
    Number.isSafeInteger(value.at)
  );
}

function nativeError(message: string): ErrorCode {
  if (/host not found/i.test(message)) return "chatgpt_desktop_host";
  if (/permission|forbidden/i.test(message)) return "chatgpt_desktop_access";
  return "chatgpt_desktop_unavailable";
}

export async function desktopCommand(request: DesktopRequest): Promise<Reply> {
  if (typeof chrome.runtime.connectNative !== "function")
    return { ok: false, error: "chatgpt_desktop_access" };
  try {
    const port = chrome.runtime.connectNative("com.doview.browser_mods");
    return await new Promise<Reply>((resolve) => {
      function finish(result: Reply, close = true) {
        clearTimeout(timeout);
        if (close) port.disconnect();
        resolve(result);
      }
      const timeout = setTimeout(() => {
        finish({ ok: false, error: "chatgpt_desktop_unavailable" });
      }, 6000);
      port.onDisconnect.addListener(() => {
        finish(
          {
            ok: false,
            error: nativeError(chrome.runtime.lastError?.message ?? ""),
          },
          false,
        );
      });
      port.onMessage.addListener((raw: unknown) => {
        if (raw && typeof raw === "object") {
          if ("ok" in raw && raw.ok === true) {
            if ("candidates" in raw && Array.isArray(raw.candidates)) {
              finish({
                ok: true,
                candidates: raw.candidates.filter(isCandidate).slice(0, 32),
              });
              return;
            }
            const at = "at" in raw ? raw.at : undefined;
            if (typeof at === "number" && Number.isSafeInteger(at)) {
              finish({ ok: true, at });
              return;
            }
            if ("window" in raw && typeof raw.window === "string") {
              finish({ ok: true, window: raw.window });
              return;
            }
            finish({
              ok: true,
              canCompare: "protocol" in raw && raw.protocol === 2,
            });
            return;
          }
          if (
            "code" in raw &&
            typeof raw.code === "string" &&
            Object.hasOwn(errors, raw.code)
          ) {
            finish({
              ok: false,
              error: errors[raw.code as keyof typeof errors],
              retryable: raw.code === "target_unavailable",
            });
            return;
          }
        }
        finish({ ok: false, error: "chatgpt_desktop_unavailable" });
      });
      try {
        port.postMessage(request);
      } catch {
        finish({ ok: false, error: "chatgpt_desktop_unavailable" });
      }
    });
  } catch {
    return { ok: false, error: "chatgpt_desktop_unavailable" };
  }
}
