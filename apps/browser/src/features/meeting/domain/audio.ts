export function voiced(samples: Int16Array) {
  let energy = 0;
  for (const sample of samples) energy += sample ** 2;
  return samples.length > 0 && energy / samples.length > 350;
}
export function wave(samples: Int16Array) {
  const size = Math.max(24000, samples.byteLength);
  const buffer = new ArrayBuffer(44 + size);
  const header = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const label = (at: number, text: string) => {
    bytes.set(new TextEncoder().encode(text), at);
  };
  label(0, "RIFF");
  header.setUint32(4, 36 + size, true);
  label(8, "WAVEfmt ");
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, 24000, true);
  header.setUint32(28, 48000, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  label(36, "data");
  header.setUint32(40, size, true);
  new Int16Array(buffer, 44).set(samples);
  return buffer;
}
