declare class AudioWorkletProcessor {
  port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processor: typeof AudioWorkletProcessor,
): void;

// 48 kHz -> 24 kHz mono PCM, sent in 200 ms frames.
export function registerMeetingPcm() {
  class MeetingPcm extends AudioWorkletProcessor {
    private samples = new Int16Array(meetingPcmFrame);
    private position = 0;
    private count = 0;
    private sum = 0;

    constructor() {
      super();
      this.port.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (data !== "flush") return;
        this.publish();
        this.port.postMessage("flushed");
      };
    }

    private publish() {
      if (!this.position) return;
      const pcm = this.samples.slice(0, this.position);
      this.port.postMessage(pcm.buffer, [pcm.buffer]);
      this.position = 0;
    }

    process(inputs: Float32Array[][]) {
      for (const sample of inputs[0]?.[0] ?? []) {
        this.sum += sample;
        if (++this.count < 2) continue;
        this.samples[this.position++] =
          Math.max(-1, Math.min(1, this.sum / 2)) * 32767;
        this.sum = 0;
        this.count = 0;
        if (this.position === this.samples.length) this.publish();
      }
      return true;
    }
  }
  registerProcessor("browser-mods-meeting", MeetingPcm);
}
import { meetingPcmFrame } from "../../../contracts/meeting-audio";
