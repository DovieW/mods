export const playbackRuntimeKey = "mods.playbackSpeed.runtime";
export const playbackSettingsKey = "mods.playbackSpeed.v1";
export const playbackRulesKey = "mods.playbackSpeed.rules.v1";

export const playbackActions = [
  "slower",
  "faster",
  "rewind",
  "advance",
  "reset",
  "preferred",
] as const;
export type PlaybackAction =
  (typeof playbackActions)[number] | { rate: number };

export type PlaybackPlayer = {
  id: number;
  kind: "Video" | "Audio";
  rate: number;
  playing: boolean;
  area: number;
  usedAt: number;
  seekable: boolean;
  rateAdjustable: boolean;
};

export type PlaybackTarget = PlaybackPlayer & { documentId: string };

export const playbackCommands = {
  "playback-slower": "slower",
  "playback-faster": "faster",
  "playback-rewind": "rewind",
  "playback-advance": "advance",
  "playback-reset": "reset",
  "playback-preferred": "preferred",
} as const satisfies Readonly<Record<string, PlaybackAction>>;
