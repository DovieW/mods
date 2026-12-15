import { homeSiteRequirements } from "../../home-dictation/public-options";
import { playbackSiteRequirements } from "../../playback-speed/public-options";
import { CHATGPT_ORIGINS } from "../../../contracts/chatgpt-screenshot";
import { SPLIT_SCREENSHOT_ORIGINS } from "../../../contracts/clipboard";
import { MEDIA_ORIGINS } from "../../../contracts/media";
import { PAGE_MARKDOWN_ORIGINS } from "../../../contracts/page-markdown";
import { activitySiteRequirements } from "../../chatgpt-activity/public-options";
import { chatgptAttachmentEnabled } from "../../chatgpt-screenshot/public-options";
import { domainWarningSiteRequirements } from "../../domain-warning/public-options";
import { linkRuleSiteRequirements } from "../../link-rules/public-options";
import { middleClickSiteRequirements } from "../../middle-click-search/public-options";
import { pageRuleSiteRequirements } from "../../page-rules/public-options";
import { pageAlertSiteRequirements } from "../../performance/public-options";
import { rdpSiteRequirements } from "../../rdp-download/public-options";
import { highlightSiteRequirements } from "../../selection-highlight/public-options";
import { urlRuleSiteRequirements } from "../../url-rules/public-options";
import { webmcpSiteRequirements } from "../../webmcp/public-options";
import { autoplaySiteRequirements } from "../../youtube-autoplay/public-options";

type Requirements = () => Promise<readonly (readonly string[])[]>;
const features = [
  ["Remote Send", homeSiteRequirements],
  ["ChatGPT Activity", activitySiteRequirements],
  [
    "ChatGPT screenshot attachment",
    async () => ((await chatgptAttachmentEnabled()) ? [CHATGPT_ORIGINS] : []),
  ],
  ["Selection highlighting", highlightSiteRequirements],
  ["Link opening rules", linkRuleSiteRequirements],
  ["URL rules", urlRuleSiteRequirements],
  ["Page rules", pageRuleSiteRequirements],
  ["RDP download helper", rdpSiteRequirements],
  ["Playback Speed", playbackSiteRequirements],
  ["Middle-click search", middleClickSiteRequirements],
  ["Unicode domain warning", domainWarningSiteRequirements],
  ["WebMCP inspector", webmcpSiteRequirements],
  ["Page performance alerts", pageAlertSiteRequirements],
  ["YouTube autoplay and background grace period", autoplaySiteRequirements],
] satisfies readonly (readonly [string, Requirements])[];

export type SiteAccessSnapshot = {
  origins: string[];
  uses: { name: string; requirements: readonly (readonly string[])[] }[];
};

export const siteAccess = {
  markdownAllowed: () =>
    chrome.permissions.contains({ origins: PAGE_MARKDOWN_ORIGINS }),
  async read(
    mediaEnabled: boolean,
    captureEnabled: boolean,
  ): Promise<SiteAccessSnapshot> {
    const [permissions, uses] = await Promise.all([
      chrome.permissions.getAll(),
      Promise.all(
        features.map(async ([name, load]) => ({
          name,
          requirements: await load(),
        })),
      ),
    ]);
    uses.push({
      name: "AI Assistant screenshots",
      requirements: [["<all_urls>"]],
    });
    if (mediaEnabled)
      uses.push({ name: "Pause web media", requirements: [MEDIA_ORIGINS] });
    if (captureEnabled)
      uses.push({
        name: "Split screenshots",
        requirements: [SPLIT_SCREENSHOT_ORIGINS],
      });
    uses.push({
      name: "Multi-tab Markdown copy",
      requirements: [PAGE_MARKDOWN_ORIGINS],
    });
    return { origins: (permissions.origins ?? []).sort(), uses };
  },
  allowAll() {
    return chrome.permissions.request({ origins: ["<all_urls>"] });
  },
  allowPageMarkdown() {
    return chrome.permissions.request({ origins: PAGE_MARKDOWN_ORIGINS });
  },
  async revoke(origin: string) {
    const access = { origins: [origin] };
    const removed = await chrome.permissions.remove(access);
    return { removed, stillAllowed: await chrome.permissions.contains(access) };
  },
  watch(refresh: () => void) {
    const onOrigins = ({ origins }: chrome.permissions.Permissions) => {
      if (origins?.length) refresh();
    };
    chrome.permissions.onAdded.addListener(onOrigins);
    chrome.permissions.onRemoved.addListener(onOrigins);
    return () => {
      chrome.permissions.onAdded.removeListener(onOrigins);
      chrome.permissions.onRemoved.removeListener(onOrigins);
    };
  },
};
