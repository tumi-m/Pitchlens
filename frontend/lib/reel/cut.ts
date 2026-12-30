import type { EncodedPacket, InputAudioTrack, InputVideoTrack, VideoCodec } from "mediabunny";
import { videoReader } from "./reader";
import { drawClosing, drawOpening, drawOverlay } from "./graphics";
import {
  CLOSING_SECONDS, DEFAULT_COLOURS, OPENING_SECONDS, REPLAY_SLOWDOWN, reelSeconds, replayFor, scoreKnown, shareSeconds,
  type Clip, type ReelInput, type ReelMatch,
} from "./reel";

/**
 * Cuts the reel on this device: only the bytes of the clips are read from the
 * file, so a 3 GB match needs no upload and never has to fit in memory.
 *
 * "share": 720p with the score and caption drawn on the picture, a card at each
 * end and a slow replay after each clip with a goal (neither when the sound cannot pause).
 * "original": the camera's own pictures copied untouched (no score; clips start
 * up to a few seconds early, on the nearest whole picture).
 */
export type ReelQuality = "share" | "original";
export type ReelFile = { blob: Blob; seconds: number; hasSound: boolean };

const SHARE_LONG_SIDE = 1280;
const SHARE_FPS = 30;
const SHARE_BITRATE = 4_000_000;
/** Cards stand still: a few pictures a second keep players and scrubbing happy. */
const CARD_FPS = 5;

export class ReelError extends Error {}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

export function shareSize(width: number, height: number) {
  const scale = Math.min(1, SHARE_LONG_SIDE / Math.max(width, height));
  return { width: even(width * scale), height: even(height * scale) };
}

/**
 * AAC-LC packets with every channel empty (gains only, no sound data), by channel count,
 * for the standard layouts: centre, front pair, back, back pair, low-frequency.
 */
const SILENT_AAC: Record<number, string> = {
  1: "00c800802380",
  2: "210049900219002380",
  3: "00c800010800190320e0",
  4: "00c80001080019032002c80007",
  5: "00c80001080019032023000320641c",
  6: "00c80001080019032023000320640c190000e0",
};
const bytesOf = (hex: string) => Uint8Array.from(hex.match(/../g)!, (b) => parseInt(b, 16));

/** Surround files may describe a layout of their own (0 here): the packets above are not for those. */
function aacLayout({ description }: AudioDecoderConfig) {
  if (!description) return 0;
  const bytes = ArrayBuffer.isView(description)
    ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
    : new Uint8Array(description);
  return (bytes[1] >> 3) & 15;
}

/**
 * One packet of silence, for the parts of the reel that have no sound. Browsers play
 * sound packets back to back, so silence has to be there: a hole would let the next
 * clip's sound start under the card or replay before it. null: a codec we have none for.
 */
function silentPacket(codec: string, config: AudioDecoderConfig, like: EncodedPacket) {
  const channels = config.numberOfChannels;
  if (codec === "opus" && channels <= 2) return { data: new Uint8Array([0xf8, 0xff, 0xfe]), duration: 0.02 };
  if (/^mp4a\.(40\.0?2|67)$/.test(config.codec) && SILENT_AAC[channels] && (channels <= 2 || aacLayout(config) === channels))
    return { data: bytesOf(SILENT_AAC[channels]), duration: 1024 / config.sampleRate };
  if (codec === "mp3") {
    // A real packet's header with nothing after it is a silent one.
    const data = new Uint8Array(like.data.length);
    data.set([like.data[0], like.data[1] | 1, like.data[2], like.data[3]]);
    return { data, duration: like.duration };
  }
  if (/^pcm-[sf]/.test(codec)) return { data: new Uint8Array(like.data.length), duration: like.duration };
  return null;
}

type Mediabunny = typeof import("mediabunny");

/** The recording's sound if an MP4 can carry it as it is, with a packet of silence like its own when there is one. */
async function soundOf(mb: Mediabunny, input: InstanceType<Mediabunny["Input"]>) {
  // Sound is copied as recorded in both versions: no phone has to re-encode it.
  const audio: InputAudioTrack | null = await input.getPrimaryAudioTrack();
  const codec = audio && (await audio.getCodec());
  const config = audio && (await audio.getDecoderConfig());
  if (!codec || !config || !new mb.Mp4OutputFormat().getSupportedAudioCodecs().includes(codec)) return null;
  const sink = new mb.EncodedPacketSink(audio);
  const like = await sink.getFirstPacket();
  return like && { source: new mb.EncodedAudioPacketSource(codec), sink, config, silent: silentPacket(codec, config, like) };
}

/**
 * Whether the share reel of this file can have cards and replays. They are silent, and
 * for a few kinds of sound we have no silence: the clips then follow each other directly,
 * as sound that runs ahead of the picture from the first card on, or none, would be worse.
 */
export async function takesExtras(file: Blob): Promise<boolean> {
  const mb = await videoReader();
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  try {
    const sound = await soundOf(mb, input);
    return !sound || !!sound.silent;
  } finally {
    input.dispose();
  }
}

/** For recordings that do not store their length (some browser and screen recorders). */
export async function measureSeconds(file: Blob): Promise<number> {
  const mb = await videoReader();
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  try {
    return await input.computeDuration();
  } finally {
    input.dispose();
  }
}

export async function cutReel(
  file: Blob,
  clips: Clip[],
  tagged: ReelInput,
  quality: ReelQuality,
  options: { signal?: AbortSignal; onProgress?: (fraction: number) => void; replays?: boolean } = {},
): Promise<ReelFile> {
  const { signal, onProgress, replays = true } = options;
  const match: ReelMatch = { ...tagged, colours: tagged.colours ?? DEFAULT_COLOURS };
  if (!clips.length) throw new ReelError("Tag at least one moment first.");
  const mb = await videoReader(signal);
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  let output: InstanceType<typeof mb.Output> | null = null;
  try {
    if (!(await input.canRead())) throw new ReelError("This file is not a video Pitchlens can cut. Use an MP4 or MOV.");
    const video: InputVideoTrack | null = await input.getPrimaryVideoTrack();
    if (!video) throw new ReelError("This file has no video in it.");
    const format = new mb.Mp4OutputFormat({ fastStart: "in-memory" });
    const target = new mb.BufferTarget();
    output = new mb.Output({ format, target });

    const sound = await soundOf(mb, input);
    const silent = sound?.silent;
    const extras = !sound || !!silent; // see takesExtras

    const total = quality === "share" ? shareSeconds(clips, { replays, extras, partial: match.partial }) : reelSeconds(clips);
    const report = (done: number) => onProgress?.(Math.min(1, done / total));
    let soundEnd = 0;
    let hasSound = false;
    /**
     * Copies the sound under one clip; `from` in the match plays at `at` in the reel.
     * Packets are laid end to end across cuts: browsers play them back to back and
     * ignore small holes, so a hole at every cut pulls the sound ahead of the picture.
     * The first packet is the one nearest to where the sound stands, which keeps the
     * error within half a packet (about 10 ms) however many clips there are.
     */
    const copySound = async (from: number, to: number, at: number) => {
      if (!sound) return;
      const around = (await sound.sink.getPacket(from)) ?? (await sound.sink.getFirstPacket());
      if (!around) return;
      const first = (await sound.sink.getPacket(from - 2 * around.duration)) ?? (await sound.sink.getFirstPacket())!;
      for await (const packet of sound.sink.packets(first)) {
        signal?.throwIfAborted();
        const wanted = at + packet.timestamp - from;
        if (packet.timestamp >= to || soundEnd + packet.duration / 2 >= at + to - from) break;
        if (wanted < soundEnd - packet.duration / 2) continue;
        // A real silence in the recording (sound that starts late) stays where it is.
        const timestamp = wanted - soundEnd >= packet.duration ? wanted : soundEnd;
        await sound.source.add(packet.clone({ timestamp }), { decoderConfig: sound.config });
        soundEnd = timestamp + packet.duration;
        hasSound = true;
      }
    };
    /** Fills the sound up to a time in the reel, to the nearest packet, so the next clip's sound lands on it. */
    const addSilence = async (until: number) => {
      if (!sound || !silent) return;
      for (; soundEnd + silent.duration / 2 < until; soundEnd += silent.duration)
        await sound.source.add(new mb.EncodedPacket(silent.data, "key", soundEnd, silent.duration), { decoderConfig: sound.config });
    };

    let at = 0;
    if (quality === "original") {
      const codec = await video.getCodec();
      const config = await video.getDecoderConfig();
      if (!codec || !config || !format.getSupportedVideoCodecs().includes(codec))
        throw new ReelError("This video's format cannot be copied. Make the share version instead.");
      const source = new mb.EncodedVideoPacketSource(codec);
      output.addVideoTrack(source, { rotation: await video.getRotation() });
      if (sound) output.addAudioTrack(sound.source);
      await output.start();
      const sink = new mb.EncodedPacketSink(video);
      // Whole pictures can be many seconds apart. A clip whose first one lies inside the
      // clip before it simply carries that clip on: nothing is left out or shown twice.
      const parts: { start: EncodedPacket; to: number }[] = [];
      for (const clip of clips) {
        const start = (await sink.getKeyPacket(clip.from)) ?? (await sink.getFirstKeyPacket());
        if (!start || start.timestamp >= clip.to) continue;
        const last = parts[parts.length - 1];
        if (last && start.timestamp <= last.to) last.to = clip.to;
        else parts.push({ start, to: clip.to });
      }
      for (const { start, to } of parts) {
        let end = start.timestamp;
        for await (const packet of sink.packets(start)) {
          signal?.throwIfAborted();
          if (packet.timestamp >= to) break;
          // Pictures stored after the first one but shown before it need the footage we left out.
          if (packet.timestamp < start.timestamp) continue;
          await source.add(packet.clone({ timestamp: at + packet.timestamp - start.timestamp }) as EncodedPacket, {
            decoderConfig: config,
          });
          end = Math.max(end, packet.timestamp + packet.duration);
          report(at + packet.timestamp - start.timestamp);
        }
        await copySound(start.timestamp, end, at);
        at += end - start.timestamp;
      }
    } else {
      if (!(await video.canDecode()))
        throw new ReelError("This browser cannot open this video's format. Try Safari or Chrome, or the original-quality version.");
      const { width, height } = shareSize(await video.getDisplayWidth(), await video.getDisplayHeight());
      const codec: VideoCodec | null = await mb.getFirstEncodableVideoCodec(["avc", "hevc", "vp9", "av1"], {
        width,
        height,
        bitrate: SHARE_BITRATE,
      });
      if (!codec) throw new ReelError("This browser cannot make videos. Update it, or use the original-quality version.");
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) throw new ReelError("This browser could not draw the video.");
      const source = new mb.CanvasSource(canvas, { codec, bitrate: SHARE_BITRATE, keyFrameInterval: 2 });
      output.addVideoTrack(source);
      if (sound) output.addAudioTrack(sound.source);
      await output.start();
      const sink = new mb.CanvasSink(video, { width, height, fit: "contain", poolSize: 2 });
      // Some recordings do not start at 0: before the first picture there is nothing to show.
      const begins = await video.getFirstTimestamp();
      const playable = clips.map((c) => ({ ...c, from: Math.max(c.from, begins) })).filter((c) => c.to > c.from);
      if (!playable.length) throw new ReelError("No video was found at the tagged moments.");
      const card = async (draw: typeof drawOpening, seconds: number) => {
        draw(ctx, width, height, match);
        const pictures = Math.round(seconds * CARD_FPS);
        for (let i = 0; i < pictures; i++) {
          signal?.throwIfAborted();
          await source.add(at + (i * seconds) / pictures, seconds / pictures);
        }
        at += seconds;
        await addSilence(at);
        report(at);
      };
      if (extras) await card(drawOpening, OPENING_SECONDS);
      for (const clip of playable) {
        let shown = -Infinity;
        for await (const frame of sink.canvases(clip.from, clip.to)) {
          signal?.throwIfAborted();
          // 50 and 60 fps phones: every other picture is enough to share.
          if (frame.timestamp - shown < 1 / SHARE_FPS - 0.004) continue;
          shown = frame.timestamp;
          ctx.drawImage(frame.canvas, 0, 0);
          drawOverlay(ctx, width, height, match, clip, frame.timestamp);
          const offset = Math.max(0, frame.timestamp - clip.from);
          await source.add(at + offset, Math.min(1 / SHARE_FPS, Math.max(0.001, clip.to - frame.timestamp)));
          report(at + offset);
        }
        await copySound(clip.from, clip.to, at);
        at += clip.to - clip.from;

        const replay = replays && extras ? replayFor(clip) : null;
        if (!replay) continue;
        shown = -Infinity;
        for await (const frame of sink.canvases(replay.from, replay.to)) {
          signal?.throwIfAborted();
          // Played slower, there is room for every picture a 60 fps phone took.
          if (frame.timestamp - shown < 1 / SHARE_FPS / REPLAY_SLOWDOWN - 0.004) continue;
          shown = frame.timestamp;
          ctx.drawImage(frame.canvas, 0, 0);
          drawOverlay(ctx, width, height, match, clip, frame.timestamp, replay);
          const offset = Math.max(0, frame.timestamp - replay.from) * REPLAY_SLOWDOWN;
          const left = (replay.to - replay.from) * REPLAY_SLOWDOWN - offset;
          await source.add(at + offset, Math.min(REPLAY_SLOWDOWN / SHARE_FPS, Math.max(0.001, left)));
          report(at + offset);
        }
        at += (replay.to - replay.from) * REPLAY_SLOWDOWN;
        await addSilence(at);
      }
      if (extras && scoreKnown(match)) await card(drawClosing, CLOSING_SECONDS);
    }
    if (at <= 0) throw new ReelError("No video was found at the tagged moments.");
    signal?.throwIfAborted();
    await output.finalize();
    signal?.throwIfAborted();
    onProgress?.(1);
    return { blob: new Blob([target.buffer!], { type: "video/mp4" }), seconds: at, hasSound };
  } catch (e) {
    if (output && output.state !== "finalized") await output.cancel().catch(() => {});
    throw e;
  } finally {
    input.dispose();
  }
}
