import { lazy, Suspense, type ReactNode } from "react";
import type { OptionsSourceTab } from "../../../contracts/options-source";
import { optionsHash, type SettingsPage } from "./model";

const RoutineSettings = lazy(async () => ({
  default: (await import("../../routines/public-options")).RoutineSettings,
}));
const PageChooser = lazy(async () => ({
  default: (await import("../../new-tab/public-options")).PageChooser,
}));
const AutoDiscardSettings = lazy(async () => ({
  default: (await import("../../tabs/public-options")).AutoDiscardSettings,
}));
const TabDiscardPanel = lazy(async () => {
  const { TabDiscardPanel } = await import("../../tabs/public-options");
  return { default: TabDiscardPanel };
});
const LinkRulesSettings = lazy(async () => {
  const { LinkRulesSettings } = await import("../../link-rules/public-options");
  return { default: LinkRulesSettings };
});
const InstantBookmarkSettings = lazy(async () => {
  const { InstantBookmarkSettings } =
    await import("../../quick-bookmark/public-options");
  return { default: InstantBookmarkSettings };
});
const UrlRulesSettings = lazy(async () => {
  const { UrlRulesSettings } = await import("../../url-rules/public-options");
  return { default: UrlRulesSettings };
});
const PinRulesSettings = lazy(async () => {
  const { PinRulesSettings } = await import("../../pin-rules/public-options");
  return { default: PinRulesSettings };
});
const ExtensionManagerSettings = lazy(async () => {
  const { ExtensionManagerSettings } =
    await import("../../extension-manager/public-options");
  return { default: ExtensionManagerSettings };
});
const ExtensionArchiveSettings = lazy(async () => {
  const { ExtensionArchiveSettings } =
    await import("../../extension-archive/public-options");
  return { default: ExtensionArchiveSettings };
});
const YoutubeAutoplaySettings = lazy(async () => {
  const { YoutubeAutoplaySettings } =
    await import("../../youtube-autoplay/public-options");
  return { default: YoutubeAutoplaySettings };
});
const VideoSaveSettings = lazy(async () => {
  const { VideoSaveSettings } = await import("../../video-save/public-options");
  return { default: VideoSaveSettings };
});
const VoiceNoteSettings = lazy(async () => {
  const { VoiceNoteSettings } =
    await import("../../voice-notes/public-options");
  return { default: VoiceNoteSettings };
});
const MeetingSettings = lazy(async () => {
  const { MeetingSettings } = await import("../../meeting/public-options");
  return { default: MeetingSettings };
});
const PageAlertSettings = lazy(async () => {
  const { PageAlertSettings } =
    await import("../../performance/public-options");
  return { default: PageAlertSettings };
});
const PauseRestoredTabsSettings = lazy(async () => {
  const { PauseRestoredTabsSettings } =
    await import("../../performance/public-options");
  return { default: PauseRestoredTabsSettings };
});
const TabLoadSettings = lazy(async () => {
  const { TabLoadSettings } = await import("../../tab-load/public-options");
  return { default: TabLoadSettings };
});
const WebmcpSettings = lazy(async () => {
  const { WebmcpSettings } = await import("../../webmcp/public-options");
  return { default: WebmcpSettings };
});
const DesktopMoveSettings = lazy(async () => {
  const { DesktopMoveSettings } =
    await import("../../virtual-desktop/public-options");
  return { default: DesktopMoveSettings };
});
const RootDomainSettings = lazy(async () => {
  const { RootDomainSettings } =
    await import("../../domain-copy/public-options");
  return { default: RootDomainSettings };
});
const BhSearchSettings = lazy(async () => {
  const { BhSearchSettings } = await import("../../bh-search/public-options");
  return { default: BhSearchSettings };
});
const DarkReaderSettings = lazy(async () => {
  const { DarkReaderSettings } =
    await import("../../dark-reader/public-options");
  return { default: DarkReaderSettings };
});
const NativeDarkSettings = lazy(async () => {
  const { NativeDarkSettings } =
    await import("../../native-dark/public-options");
  return { default: NativeDarkSettings };
});
const HomeDictation = lazy(async () => ({
  default: (await import("../../home-dictation/public-options")).HomeDictation,
}));
const DesktopConnection = lazy(async () => {
  const { DesktopConnection } =
    await import("../../ai-provider/public-options");
  return { default: DesktopConnection };
});
const AssistantSettings = lazy(async () => ({
  default: (await import("../../assistant/public-options")).AssistantSettings,
}));
const AiProviderPreferences = lazy(async () => {
  const { AiProviderPreferences } =
    await import("../../ai-provider/public-options");
  return { default: AiProviderPreferences };
});
const PageRulesSettings = lazy(async () => {
  const { PageRulesSettings } = await import("../../page-rules/public-options");
  return { default: PageRulesSettings };
});
const SelectionHighlightSettings = lazy(async () => {
  const { SelectionHighlightSettings } =
    await import("../../selection-highlight/public-options");
  return { default: SelectionHighlightSettings };
});
const BrowserSync = lazy(async () => ({
  default: (await import("../../browser-sync/public-options")).BrowserSync,
}));
const HistorySettings = lazy(async () => ({
  default: (await import("../../chatgpt-history/public-options"))
    .HistorySettings,
}));
const ChatgptActivitySettings = lazy(async () => {
  const { ChatgptActivitySettings } =
    await import("../../chatgpt-activity/public-options");
  return { default: ChatgptActivitySettings };
});

const WebsiteTimeSettings = lazy(async () => {
  const { WebsiteTimeSettings } =
    await import("../../website-time/public-options");
  return { default: WebsiteTimeSettings };
});
const PageMarkdownAccess = lazy(async () => ({
  default: (await import("./site-access")).PageMarkdownAccess,
}));
const SiteAccess = lazy(async () => {
  const { SiteAccess } = await import("./site-access");
  return { default: SiteAccess };
});
const RulePreview = lazy(async () => {
  const { RulePreview } = await import("./rule-preview");
  return { default: RulePreview };
});

import { httpUrl } from "../../../core/rules/scope";
function siteDraft(control: string, source: OptionsSourceTab | undefined) {
  if (!control.startsWith("site-create-rule-"))
    return { request: control, site: "" };
  const site = source && !source.incognito ? httpUrl(source.url)?.hostname : "";
  return { request: site ? control.slice(5) : "", site: site ?? "" };
}
type PanelContext = {
  control: string;
  source: OptionsSourceTab | undefined;
  sourceId: number | undefined;
  disabled: readonly string[];
  popupItems: readonly string[];
  addItems: (items: string[]) => Promise<void>;
  openInspector: () => void;
};

const panels: Partial<
  Record<SettingsPage, (context: PanelContext) => ReactNode>
> = {
  "Tab Discarder": ({ disabled, control, sourceId }) =>
    !disabled.includes("Tabs") ? (
      control === "auto-discard" ? (
        <AutoDiscardSettings />
      ) : (
        <TabDiscardPanel
          reviewSource={control === "slow-tab"}
          initialMode={
            control === "tab-refresh-schedules" ||
            control === "tab-reload-actions"
              ? "reload"
              : control === "duplicate-tabs"
                ? "duplicates"
                : "discard"
          }
          sourceId={sourceId}
        />
      )
    ) : (
      <p>
        Enable Tabs &amp; windows under{" "}
        <a href={optionsHash("Tab switching")}>Tab switching</a> to use Tab
        Discarder.
      </p>
    ),
  Routines: ({ disabled, control }) => (
    <RoutineSettings
      disabled={disabled.includes("Routines")}
      control={control}
    />
  ),
  "Quick Bookmark": () => <InstantBookmarkSettings />,
  "Media controls": () => <YoutubeAutoplaySettings />,
  "Video saving": () => <VideoSaveSettings />,
  "Voice note transcripts": () => <VoiceNoteSettings />,
  Meetings: () => <MeetingSettings />,
  Rules: ({ control, source }) => (
    <RulePreview
      control={control}
      site={control === "this-site" ? (source?.url ?? "") : ""}
    />
  ),
  "Link opening rules": ({ control, source }) => (
    <LinkRulesSettings
      request={control}
      newRuleUrl={control === "new-link-rule" ? source?.url : undefined}
    />
  ),
  "URL rules": ({ control, source }) => (
    <UrlRulesSettings {...siteDraft(control, source)} />
  ),
  "Pin rules": ({ control, source }) => (
    <PinRulesSettings {...siteDraft(control, source)} />
  ),
  Performance: () => (
    <>
      <PauseRestoredTabsSettings rulesHref={optionsHash("URL rules")} />
      <TabLoadSettings />
      <PageAlertSettings />
    </>
  ),
  "Website time": () => <WebsiteTimeSettings />,
  "WebMCP inspector": () => <WebmcpSettings />,
  "Virtual desktops": () => <DesktopMoveSettings />,
  "Copy root domain": () => <RootDomainSettings />,
  "B&H search": () => <BhSearchSettings />,
  "Dark mode": () => (
    <>
      <DarkReaderSettings />
      <NativeDarkSettings />
    </>
  ),
  "Page rules": ({ control, source, openInspector, popupItems, addItems }) =>
    control === "desktop-explanations" ? (
      <>
        <a href={optionsHash("Page rules")}>Back to Page rules</a>
        <DesktopConnection
          explanations
          popupItems={popupItems}
          addItems={addItems}
        />
      </>
    ) : (
      <>
        <a href={optionsHash("Page rules", "desktop-explanations")}>
          Page Scripts explanations
        </a>
        <PageRulesSettings
          {...siteDraft(control, source)}
          source={source}
          inspecting={control === "page-scripts"}
          openInspector={openInspector}
        />
      </>
    ),
  "Selection highlighting": () => <SelectionHighlightSettings />,
  "Browser Sync": () => <BrowserSync />,
  "AI Chat History": () => <HistorySettings />,
  "ChatGPT tabs": () => <ChatgptActivitySettings />,
  "Desktop Mods": ({ popupItems, addItems }) => (
    <DesktopConnection popupItems={popupItems} addItems={addItems} />
  ),
  "New Tab": () => <PageChooser />,
  "Remote Send": () => <HomeDictation />,
  "Page Markdown": () => <PageMarkdownAccess />,
  "AI Assistant": () => <AssistantSettings />,
  "AI provider": () => <AiProviderPreferences />,
  "Extension manager": () => <ExtensionManagerSettings />,
  "Extension ZIP export": () => <ExtensionArchiveSettings />,
  Permissions: ({ disabled }) => (
    <SiteAccess
      mediaEnabled={!disabled.includes("Media")}
      captureEnabled={!disabled.includes("Clipboard")}
    />
  ),
};

export function SettingsPanel({
  page,
  ...context
}: PanelContext & { page: SettingsPage }) {
  const render = panels[page];
  if (!render) return null;
  return (
    <Suspense fallback={<p role="status">Loading settings…</p>}>
      {render(context)}
    </Suspense>
  );
}
