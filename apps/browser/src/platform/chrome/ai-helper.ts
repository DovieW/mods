export const aiHost = "com.doview.browser_mods";
export const aiPermission: chrome.permissions.Permissions = {
  permissions: ["nativeMessaging"],
};

const errors: Record<string, string> = {
  key_missing: "Set up your OpenAI key for the desktop helper.",
  key_file_private: "Use a regular key file readable only by your user.",
  key_invalid: "The desktop helper couldn’t read a valid OpenAI key.",
  openai_auth: "OpenAI rejected the key or this project’s access.",
  openai_limit: "OpenAI reached a rate or account quota limit.",
  openai_unavailable: "The desktop helper couldn’t reach OpenAI.",
  openai_failed: "OpenAI couldn’t finish the request.",
  openai_model:
    "OpenAI couldn’t use that transcription model. Check the model ID and project access.",
  openai_response: "OpenAI returned an incomplete response.",
  desktop_audio_unavailable: "The desktop audio source is unavailable.",
  helper_missing: "Install or update the Browser Mods desktop helper.",
  capture_failed:
    "Chrome couldn’t start audio capture. Check the selected tab and retry.",
  capture_changed:
    "The captured tab closed or navigated. The meeting has ended.",
  capture_delayed:
    "Transcription fell behind. Capture stopped and the transcript is available.",
  meeting_lost: "The meeting connection closed. Your transcript is available.",
  transcript_limit:
    "The transcript reached the session limit. Copy it before starting another meeting.",
};

export function aiError(code: unknown) {
  const message =
    typeof code === "string" && Object.hasOwn(errors, code)
      ? errors[code]
      : undefined;
  return message ?? "The meeting or AI action could not finish.";
}

export class AiHelperError extends Error {
  constructor(readonly code: string) {
    super(aiError(code));
  }
}

export async function aiRequest(request: Record<string, unknown>) {
  const reply: unknown = await chrome.runtime
    .sendNativeMessage(aiHost, request)
    .catch(() => undefined);
  if (!reply || typeof reply !== "object" || !("ok" in reply))
    throw new AiHelperError("helper_missing");
  if (reply.ok !== true)
    throw new AiHelperError(
      "code" in reply && typeof reply.code === "string"
        ? reply.code === "invalid_request"
          ? "helper_missing"
          : reply.code
        : "openai_failed",
    );
  return reply;
}
