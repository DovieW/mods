// Runs in the page world. The isolated listener supplies no settings or
// privileges. A wake-up only retries the ordinary, cancelable play check.
export function interceptVideoPlay() {
  const prototype = HTMLMediaElement.prototype;
  const originalPlay = Object.getOwnPropertyDescriptor(prototype, "play")
    ?.value as typeof prototype.play | undefined;
  const originalPause = Object.getOwnPropertyDescriptor(prototype, "pause")
    ?.value as typeof prototype.pause | undefined;
  if (!originalPlay || !originalPause) return;
  const nativePlay = originalPlay;
  const nativePause = originalPause;
  const pending = new WeakMap<
    HTMLVideoElement,
    {
      promise: Promise<void>;
      current: () => boolean;
      cancel: () => void;
    }
  >();
  function request(video: HTMLVideoElement, name: string) {
    return video.dispatchEvent(
      new Event(name, { cancelable: true, composed: true }),
    );
  }
  function attempt(video: HTMLVideoElement) {
    if (!request(video, "mods-youtube-before-play"))
      return Promise.reject(
        new DOMException("Autoplay blocked", "NotAllowedError"),
      );
    return nativePlay.call(video);
  }
  function hold(video: HTMLVideoElement) {
    // Some players tear down a video on the first rejected play promise.
    // Preserve that promise until the extension can actually decide.
    const job = Promise.withResolvers<undefined>();
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    const src = video.src;
    const stream = video.srcObject;
    const deadline = setTimeout(cancel, 65000); // Maximum grace plus startup.
    function current() {
      return (
        video.isConnected && video.src === src && video.srcObject === stream
      );
    }
    function clear() {
      listeners.abort();
      clearTimeout(deadline);
      pending.delete(video);
    }
    function cancel() {
      clear();
      job.reject(new DOMException("Playback request cancelled", "AbortError"));
    }
    function retry() {
      if (!current()) {
        cancel();
        return;
      }
      clear();
      job.resolve(attempt(video).then(() => undefined));
    }
    document.addEventListener("mods-youtube-settled", retry, options);
    document.addEventListener("mods-youtube-cancel", cancel, options);
    window.addEventListener("pagehide", cancel, options);
    pending.set(video, { promise: job.promise, current, cancel });
    return job.promise;
  }
  function play(this: HTMLMediaElement) {
    if (!(this instanceof HTMLVideoElement) || !this.isConnected)
      return nativePlay.call(this);
    const ready = request(this, "mods-youtube-check-pending");
    const existing = pending.get(this);
    if (existing?.current()) return existing.promise;
    existing?.cancel();
    return ready ? attempt(this) : hold(this);
  }
  function pause(this: HTMLMediaElement) {
    // A paused element emits no pause event if the page changes its mind
    // while we are still waiting to call the browser's play(). A delayed
    // pause event could also belong to the previous video on this player.
    if (this instanceof HTMLVideoElement) pending.get(this)?.cancel();
    nativePause.call(this);
  }
  prototype.play = play;
  prototype.pause = pause;
  document.addEventListener(
    "mods-youtube-stop",
    () => {
      if (prototype.play === play) prototype.play = nativePlay;
      if (prototype.pause === pause) prototype.pause = nativePause;
    },
    { once: true },
  );
}
