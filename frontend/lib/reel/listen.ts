import type { EncodedPacket } from "mediabunny";
import { videoReader } from "./reader";

/**
 * Finds the moments worth a look by ear: people shout when something happens.
 * It cannot tell a goal from an argument, so what it finds is offered, never
 * counted. Runs on this device: only the sound is read, a minute at a time.
 */
const RATE = 16_000;
/** Seconds per loudness reading. */
export const STEP = 0.25;
const PIECE_SECONDS = 60;

/** Loudness in dB of each STEP of sound. Differences between samples count, not the
 *  samples: that leaves out wind and a hand on the phone, and keeps voices and whistles. */
export function loudness(samples: Float32Array, rate: number): number[] {
  const size = Math.round(rate * STEP);
  const levels: number[] = [];
  for (let from = 0; from + size / 2 < samples.length; from += size) {
    const to = Math.min(samples.length, from + size);
    let sum = 0;
    for (let i = Math.max(1, from); i < to; i++) sum += (samples[i] - samples[i - 1]) ** 2;
    levels.push(10 * Math.log10(sum / (to - from) + 1e-10));
  }
  return levels;
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** At least this much louder than the minute and a half around it. A goal roar over a steady
 *  crowd is only about 5 dB; what is found is looked at, so a few too many do little harm. */
const MIN_RISE = 3;
const APART = 25;

/** Times (in seconds, in order) where the noise jumps out from its surroundings, at most `most`. */
export function loudMoments(levels: number[], most: number): number[] {
  const wide = Math.round(45 / STEP);
  const short = Math.round(0.75 / STEP);
  // A shout lasts; a ball against the boards does not. The median of 1.75 s drops single bangs.
  const held = levels.map((_, i) => median(levels.slice(Math.max(0, i - short), i + short + 1)));
  // The surroundings change slowly: one reading every two seconds is enough.
  const every = Math.round(2 / STEP);
  const around: number[] = [];
  for (let i = 0; i < levels.length; i += every) around.push(median(levels.slice(Math.max(0, i - wide), i + wide + 1)));
  const rise = held.map((v, i) => v - around[Math.floor(i / every)]);
  // In a noisy hall ordinary play swings more: ask for more there, up to what a roar over it reaches.
  const swing = median(rise.map(Math.abs));
  const floor = Math.max(MIN_RISE, Math.min(5, swing * 2.5));
  const order = rise.map((_, i) => i).filter((i) => rise[i] >= floor).sort((a, b) => rise[b] - rise[a]);
  const found: number[] = [];
  for (const peak of order) {
    if (found.length >= most) break;
    // The shout starts when the thing happens, and is loudest a little later.
    let start = peak;
    while (start > 0 && peak - start < 6 / STEP && rise[start - 1] >= rise[peak] / 2) start--;
    const t = start * STEP;
    if (found.every((other) => Math.abs(other - t) >= APART)) found.push(t);
  }
  return found.sort((a, b) => a - b);
}

/** One clip to look at for every three minutes of match: a few minutes' work for a whole one. */
export const clipsToFind = (duration: number) => Math.min(15, Math.max(3, Math.round(duration / 180)));

export class CannotListen extends Error {}

export async function listenForMoments(
  file: Blob,
  duration: number,
  options: { signal?: AbortSignal; onProgress?: (fraction: number) => void } = {},
): Promise<number[]> {
  const { signal, onProgress } = options;
  const mb = await videoReader(signal);
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  try {
    const audio = await input.getPrimaryAudioTrack();
    const codec = await audio?.getCodec();
    const config = await audio?.getDecoderConfig();
    if (!audio || !codec || !config || !new mb.Mp4OutputFormat().getSupportedAudioCodecs().includes(codec))
      throw new CannotListen("no sound that can be read");
    const levels: number[] = [];
    // Every browser can decode a small sound file; not every one can decode packets.
    // A minute at a time, or a whole match would take a gigabyte.
    const hear = async (packets: EncodedPacket[], from: number) => {
      const target = new mb.BufferTarget();
      const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: "in-memory" }), target });
      const source = new mb.EncodedAudioPacketSource(codec);
      output.addAudioTrack(source);
      await output.start();
      const zero = packets[0].timestamp;
      for (const p of packets) await source.add(p.clone({ timestamp: Math.max(0, p.timestamp - zero) }), { decoderConfig: config });
      await output.finalize();
      const heard = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(target.buffer!);
      // Where this piece belongs, whatever was missing before it.
      const at = Math.round(from / STEP);
      while (levels.length < at) levels.push(levels[levels.length - 1] ?? -100);
      loudness(heard.getChannelData(0), RATE).forEach((v, i) => { levels[at + i] = v; });
    };
    let piece: EncodedPacket[] = [];
    for await (const packet of new mb.EncodedPacketSink(audio).packets()) {
      signal?.throwIfAborted();
      if (packet.timestamp < 0) continue;
      if (piece.length && packet.timestamp - piece[0].timestamp >= PIECE_SECONDS) {
        await hear(piece, piece[0].timestamp);
        onProgress?.(Math.min(1, packet.timestamp / duration));
        piece = [];
      }
      piece.push(packet);
    }
    if (piece.length) await hear(piece, piece[0].timestamp);
    signal?.throwIfAborted();
    return loudMoments(levels, clipsToFind(duration)).filter((t) => t < duration);
  } finally {
    input.dispose();
  }
}
