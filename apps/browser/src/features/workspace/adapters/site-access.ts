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
    "ChatGPT History",
    async () =>
      (await import("../../chatgpt-history/public-options")).historySites(),
  ],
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
  granted: string[];
  allSites: boolean;
  uses: { name: string; requirements: readonly (readonly string[])[] }[];
};

const manifest = chrome.runtime.getManifest();
const optional =
  manifest.manifest_version === 3 ? (manifest.optional_permissions ?? []) : [];
const allSites = "<all_urls>";
const broad =
  manifest.manifest_version === 3
    ? (manifest.optional_host_permissions ?? [])
    : [];

export const siteAccess = {
  optional: [...optional].sort(),
  required: [...(manifest.permissions ?? [])].sort(),
  allSites,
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
    return {
      origins: permissions.origins ?? [],
      granted: permissions.permissions ?? [],
      uses,
      allSites: await chrome.permissions.contains({ origins: [allSites] }),
    };
  },
  approve(key: string, snapshot: SiteAccessSnapshot) {
    if (key === "all")
      return chrome.permissions.request({
        permissions: optional.filter((p) => !snapshot.granted.includes(p)),
        origins: snapshot.allSites ? [] : [allSites],
      });
    return chrome.permissions.request(
      key === allSites
        ? { origins: [allSites] }
        : { permissions: optional.filter((p) => p === key) },
    );
  },
  revoke(key: string, snapshot: SiteAccessSnapshot) {
    return chrome.permissions.remove(
      key === allSites
        ? {
            origins: snapshot.origins.filter((origin) =>
              broad.includes(origin),
            ),
          }
        : { permissions: optional.filter((p) => p === key) },
    );
  },
  allowPageMarkdown() {
    return chrome.permissions.request({ origins: PAGE_MARKDOWN_ORIGINS });
  },
  watch(refresh: () => void) {
    chrome.permissions.onAdded.addListener(refresh);
    chrome.permissions.onRemoved.addListener(refresh);
    return () => {
      chrome.permissions.onAdded.removeListener(refresh);
      chrome.permissions.onRemoved.removeListener(refresh);
    };
  },
};
