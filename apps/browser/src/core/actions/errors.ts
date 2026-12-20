// Only these fixed codes/messages cross the worker boundary or enter storage.
const COMMAND_ERROR_MESSAGES = {
  bookmark_permission: "Allow bookmarks access to use Quick Bookmark.",
  bookmark_source_changed:
    "The active tab changed. Reopen Quick Bookmark and try again.",
  bookmark_unavailable:
    "This bookmark or folder is unavailable, managed by Chrome, or uses an unsupported address.",
  instant_bookmark_folder:
    "Choose a folder for Instant Bookmark in Quick Bookmark settings.",
  performance_private:
    "Open Browser Mods Performance in a regular Chrome window.",
  profile_busy:
    "A tab profile is already running. Finish it before starting another.",
  profile_web_tab: "Select a regular HTTP or HTTPS page to profile.",
  profile_permission:
    "Chrome could not grant temporary access. Use the toolbar icon or the assigned shortcut on the page you want to profile.",
  no_window: "Open a regular Chrome window, then try again.",
  oryx_key:
    "Select a single editable key in an Oryx draft on configure.zsa.io. Close the key editor first, leaving the key selected.",
  oryx_access:
    "Open the Browser Mods toolbar on Oryx and try again. If the editor changed, check for a Browser Mods update.",
  page_images_tab:
    "Choose an active web page in a regular window and try again.",
  page_images_access:
    "Could not read this tab. Open the toolbar on the page and try again.",
  page_images_open: "Could not open the image gallery.",
  no_tab: "The tab or window closed. Choose an open tab and try again.",
  no_previous_tab: "No previous tab is available yet. Switch tabs first.",
  history_end:
    "You reached the oldest available tab in this history. Use Newer recent tab to retrace your steps.",
  history_start:
    "You are at the newest available tab in this history. Use Older recent tab to move back.",
  no_other_window:
    "Open another Chrome window in the same browsing mode first.",
  desktop_permission:
    "Allow access in Browser Mods Options → Virtual desktops.",
  desktop_source:
    "Could not match the source tab to its desktop. Retry from the tab you want to move.",
  desktop_unavailable:
    "The desktop layout could not be read. Check the Browser Mods desktop helper in Options.",
  desktop_destination:
    "Open a Chrome window on the neighboring desktop in the same browsing mode.",
  desktop_ambiguous:
    "Several Chrome windows match on that desktop. Leave one destination window and try again.",
  desktop_focus:
    "The tab moved, but Chrome could not bring it forward. Check the desktop on the right.",
  desktop_edge: "There is no virtual desktop in that direction.",
  desktop_split_view:
    "Separate the split view before moving a tab to another desktop.",
  dark_site_access:
    "Allow Browser Mods access to this site in Permissions, then try again.",
  dark_site_limit: "Remove a dark mode site rule before adding another.",
  dark_shortcut_conflict:
    "Alt+Shift+E is assigned to Browser Mods. Use the site toggle directly or reassign the shortcut in Chrome.",
  dark_reader_brightness:
    "The active page is already dark, filtered, or could not be confidently measured as bright.",
  dark_reader_helper:
    "The desktop helper couldn’t send the Dark Reader shortcut. Use the updated helper and keep Chrome focused.",
  native_dark_control:
    "Browser Mods couldn’t identify one clear dark-theme control on this page.",
  native_dark_verify:
    "The site didn’t turn dark after the change. No rule was saved.",
  native_dark_limit:
    "Remove a saved site dark theme in Options before saving another.",
  native_dark_ai_helper:
    "Dark-mode discovery couldn’t reach OpenAI through the helper. Check OpenAI setup in Meetings.",
  no_group: "Create a tab group in this window first.",
  no_url:
    "A selected tab has no available URL. Wait for it to load, then try again.",
  no_web_url:
    "Select a web page first. This action needs an HTTP or HTTPS address.",
  permission_denied:
    "Site access was declined. Try Pause again and allow access.",
  mono_permission:
    "Open the Browser Mods toolbar menu and allow tab audio capture.",
  mono_capture:
    "Chrome could not route this tab’s audio. Use the toolbar or shortcut on the tab you want to hear in mono.",
  mute_partial:
    "Chrome could not mute some tabs. They may have closed or be in use.",
  playback_unavailable:
    "No eligible player could make that change. Check Playback Speed settings and website access.",
  media_partial:
    "Some pages could not be paused. They may block access or have closed.",
  discard_partial:
    "Some selected tabs could not be discarded. Chrome may block discarding, or the tabs may have changed. Check the selection and try again.",
  discard_source_changed:
    "The current tab changed. Return to the domain you want to discard and try again.",
  clipboard_failed: "Could not copy to the clipboard. Try the shortcut again.",
  page_markdown_web:
    "Select loaded HTTP or HTTPS pages to copy them as Markdown.",
  page_markdown_changed:
    "A selected page closed, changed, or is still loading. Check the highlighted tabs and try again.",
  page_markdown_access:
    "Chrome could not read this page. Try the assigned shortcut or open Browser Mods from the toolbar on the page.",
  page_markdown_multiple_access:
    "Chrome could not read every selected page. Allow multi-tab Markdown copy in Settings → Capture & share → Page Markdown, then retry with loaded web pages.",
  page_markdown_limit:
    "The selection is too large. Copy up to 50 tabs or four million HTML characters at a time.",
  screenshot_permission:
    "Chrome has not granted capture access to this tab. Focus the page and press the screenshot shortcut again.",
  screenshot_split_permission:
    "To capture both panes, open Browser Mods Options, then Mods, and select Allow split screenshots.",
  screenshot_changed:
    "The active page changed during capture. Try the screenshot shortcut again.",
  screenshot_busy:
    "Screenshots were requested too quickly. Wait a moment and try again.",
  screenshot_failed:
    "Chrome could not capture this page. Wait for it to load and try again.",
  chatgpt_access:
    "Screenshot copied. Enable ChatGPT attachment in Screenshots settings to attach it to a draft.",
  chatgpt_export_target: "Open the ChatGPT conversation you want to export.",
  chatgpt_export_access:
    "Chrome could not read this conversation. Use the Browser Mods toolbar or an assigned shortcut on the ChatGPT tab.",
  chatgpt_export_empty:
    "ChatGPT has not displayed any messages yet. Wait for the conversation to load and try again.",
  chatgpt_export_streaming:
    "Wait for ChatGPT to finish responding before exporting the conversation.",
  chatgpt_export_changed:
    "The conversation changed during export. Keep it selected and try again.",
  chatgpt_export_incomplete:
    "Browser Mods could not collect the complete conversation. Wait for ChatGPT to load and try again.",
  chatgpt_export_size:
    "This conversation exceeds the Markdown export size limit.",
  chatgpt_export_download:
    "Chrome could not download the conversation as Markdown.",
  chatgpt_recent:
    "Screenshot copied. No ChatGPT conversation in Chrome was used within your activity window.",
  chatgpt_desktop_access:
    "Screenshot copied. Chrome did not give the shortcut access to the desktop helper. Check Screenshots settings.",
  chatgpt_desktop_host:
    "Screenshot copied. Chrome could not find the registered desktop helper.",
  chatgpt_desktop_input:
    "Screenshot copied. The desktop keyboard input service is unavailable.",
  chatgpt_desktop_upgrade:
    "Screenshot copied. Update the desktop helper to version 0.4.1 or later.",
  chatgpt_desktop_expired:
    "Screenshot copied. The desktop paste request expired before it could run.",
  chatgpt_desktop_source:
    "Screenshot copied. The source Chrome window lost focus before desktop paste.",
  chatgpt_browser_no_chat:
    "Chrome has no open ChatGPT conversation with a conversation URL.",
  chatgpt_browser_tab_unavailable:
    "Chrome's open ChatGPT conversations are suspended or navigating.",
  chatgpt_browser_no_script:
    "Chrome could not inspect activity in the ChatGPT tab.",
  chatgpt_browser_no_composer:
    "Browser Mods could not identify the composer in the ChatGPT tab.",
  chatgpt_browser_no_activity:
    "The ChatGPT page has no recorded interaction with this conversation.",
  chatgpt_browser_activity_old:
    "The last recorded interaction is outside your activity window.",
  chatgpt_neither_recent:
    "Screenshot copied. No recent ChatGPT draft was found in Chrome or the desktop app.",
  chatgpt_desktop_recent:
    "Screenshot copied. No ChatGPT desktop window qualified within your activity window.",
  chatgpt_desktop_unavailable:
    "Screenshot copied. The desktop helper could not send a paste command.",
  chatgpt_desktop_target:
    "Screenshot copied. Desktop paste could not be confirmed. Check the draft before pasting.",
  chatgpt_browser_keyboard:
    "Screenshot copied. Chrome keyboard paste could not be confirmed. Check the ChatGPT draft before pasting.",
  chatgpt_uncertain:
    "Screenshot copied. ChatGPT attachment could not be confirmed. Check the draft before pasting.",
  chatgpt_both_failed:
    "ChatGPT attachment could not be confirmed. The clipboard copy also failed.",
  chatgpt_or_terminal_recent:
    "Screenshot copied. No recent ChatGPT draft or supported terminal window was available.",
  terminal_paste_uncertain:
    "Screenshot copied. Terminal paste could not be confirmed. Check the terminal before pasting again.",
  codex_paste_uncertain:
    "Screenshot copied. Codex paste could not be confirmed. Check the draft before pasting.",
  chatgpt_copy_failed:
    "Screenshot attached to the ChatGPT draft. The clipboard copy failed.",
  chatgpt_focus_failed:
    "Screenshot attached to the ChatGPT draft. Chrome could not bring that tab forward.",
  invalid_target:
    "Choose a tab in a regular Chrome window in the same browsing mode.",
  unknown_command:
    "This action is unavailable. Reload the extension and try again.",
  meeting_failed:
    "The recording finished with an error. Check Meetings for details.",
  voice_note_failed:
    "A voice note could not be transcribed. Check site access and the desktop helper.",
  action_disabled: "This action is disabled in Browser Mods settings.",
  routine_setup:
    "Open Routines in Options to check setup, access and recent runs.",
  action_failed:
    "The action could not finish. Its tabs or groups may have changed. Try again.",
};

export function commandError(code: unknown) {
  const error = Object.assign(new Error(commandErrorMessage(code)), {
    code: "action_failed",
  });
  error.code =
    typeof code === "string" && Object.hasOwn(COMMAND_ERROR_MESSAGES, code)
      ? code
      : "action_failed";
  return error;
}

export function commandErrorCode(value: unknown): string {
  const error =
    value && typeof value === "object"
      ? (value as { code?: unknown; message?: unknown })
      : {};

  if (
    typeof error.code === "string" &&
    Object.hasOwn(COMMAND_ERROR_MESSAGES, error.code)
  )
    return error.code;
  // Classify browser errors without exposing or persisting their contents.
  if (
    /No tab with id|Invalid tab ID|No window with id|No tab\b|No window\b/i.test(
      typeof error.message === "string" ? error.message : "",
    )
  )
    return "no_tab";
  return "action_failed";
}

export function commandErrorMessage(code: unknown) {
  return typeof code === "string" && Object.hasOwn(COMMAND_ERROR_MESSAGES, code)
    ? COMMAND_ERROR_MESSAGES[code as keyof typeof COMMAND_ERROR_MESSAGES]
    : COMMAND_ERROR_MESSAGES.action_failed;
}
