// Runs in the page world. The isolated listener makes the decision synchronously.
// This event carries no settings or privileges and can only suppress playback.
export function interceptVideoPlay() {
  const prototype = HTMLMediaElement.prototype;
  const original = Object.getOwnPropertyDescriptor(prototype, "play")?.value as
    typeof prototype.play | undefined;
  if (!original) return;
  const nativePlay = original;
  function play(this: HTMLMediaElement) {
    if (
      this instanceof HTMLVideoElement &&
      this.isConnected &&
      !this.dispatchEvent(
        new Event("mods-youtube-before-play", {
          cancelable: true,
          composed: true,
        }),
      )
    ) {
      return Promise.reject(
        new DOMException("Autoplay blocked", "NotAllowedError"),
      );
    }
    return nativePlay.call(this);
  }
  prototype.play = play;
  document.addEventListener(
    "mods-youtube-stop",
    () => {
      if (prototype.play === play) prototype.play = original;
    },
    { once: true },
  );
}
