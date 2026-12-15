export function createPlaybackGate(
  startedAt: number,
  hidden: boolean,
  graceMs = 3000,
) {
  let allowed = !hidden;
  let played = false;
  return {
    select(at: number) {
      if (graceMs > 0 && at - startedAt <= graceMs) allowed = true;
      return allowed;
    },
    deliberatePlay() {
      allowed = true;
    },
    shouldPlay() {
      return allowed;
    },
    startedPlaying() {
      if (allowed) played = true;
    },
    continuesInBackground() {
      return played;
    },
  };
}

export const policyKey = "mods.youtubeAutoplay.policy";
export function policy(raw: unknown) {
  const data = raw && typeof raw === "object" ? raw : {};
  const seconds = "seconds" in data ? data.seconds : undefined;
  return {
    all: "all" in data && data.all === true,
    seconds:
      typeof seconds === "number" &&
      Number.isInteger(seconds) &&
      seconds >= 0 &&
      seconds <= 60
        ? seconds
        : 3,
  };
}
