import type { EncodedPacket, InputAudioTrack, InputVideoTrack, VideoCodec } from "mediabunny";
import { captionAt, scoreAt, type Clip, type ReelMatch } from "./reel";

/**
 * Cuts the reel on this device: only the bytes of the clips are read from the
 * file, so a 3 GB match needs no upload and never has to fit in memory.
 *
 * "share": 720p with the score and caption drawn on the picture.
 * "original": the camera's own pictures copied untouched (no score; clips start
 * up to a few seconds early, on the nearest whole picture).
 */
export type ReelQuality = "share" | "original";
export type ReelFile = { blob: Blob; seconds: number; hasSound: boolean };

const SHARE_LONG_SIDE = 1280;
const SHARE_FPS = 30;
const SHARE_BITRATE = 4_000_000;

export class ReelError extends Error {}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

export function shareSize(width: number, height: number) {
  const scale = Math.min(1, SHARE_LONG_SIDE / Math.max(width, height));
  return { width: even(width * scale), height: even(height * scale) };
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function fit(ctx: Context2D, text: string, max: number) {
  if (ctx.measureText(text).width <= max) return text;
  const letters = Array.from(text);
  while (letters.length > 1 && ctx.measureText(`${letters.join("")}…`).width > max) letters.pop();
  return `${letters.join("")}…`;
}

/** The score top left, the moment bottom left. */
export function drawOverlay(ctx: Context2D, width: number, height: number, match: ReelMatch, clip: Clip, t: number) {
  const size = Math.round(Math.min(width, height) * 0.045);
  const pad = Math.round(size * 0.55);
  const margin = Math.round(size * 0.9);
  const box = size + pad * 2;
  const label = (text: string, x: number, y: number, fill: string, ink: string) => {
    const w = ctx.measureText(text).width + pad * 2;
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, w, box);
    ctx.fillStyle = ink;
    ctx.fillText(text, x + pad, y + box / 2);
    return x + w;
  };
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.font = `600 ${size}px system-ui, sans-serif`;
  const [a, b] = scoreAt(match.moments, t);
  const team = (width - margin * 2) * 0.32;
  let x = label(fit(ctx, match.teams[0], team), margin, margin, "rgba(10,10,15,.82)", "#fff");
  x = label(`${a} – ${b}`, x, margin, "#2ecc71", "#0a0a0f");
  label(fit(ctx, match.teams[1], team), x, margin, "rgba(10,10,15,.82)", "#fff");
  label(fit(ctx, captionAt(clip, t, match.teams), width * 0.7), margin, height - margin - box, "rgba(10,10,15,.82)", "#fff");
  ctx.font = `500 ${Math.round(size * 0.6)}px system-ui, sans-serif`;
  ctx.textAlign = "right";
  ctx.fillStyle = "rgba(255,255,255,.75)";
  ctx.fillText("Pitchlens", width - margin, height - margin - box / 2);
}

/** For recordings that do not store their length (some browser and screen recorders). */
export async function measureSeconds(file: Blob): Promise<number> {
  const mb = await import("mediabunny");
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
  match: ReelMatch,
  quality: ReelQuality,
  options: { signal?: AbortSignal; onProgress?: (fraction: number) => void } = {},
): Promise<ReelFile> {
  const { signal, onProgress } = options;
  if (!clips.length) throw new ReelError("Tag at least one moment first.");
  const mb = await import("mediabunny");
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  let output: InstanceType<typeof mb.Output> | null = null;
  try {
    if (!(await input.canRead())) throw new ReelError("This file is not a video Pitchlens can cut. Use an MP4 or MOV.");
    const video: InputVideoTrack | null = await input.getPrimaryVideoTrack();
    if (!video) throw new ReelError("This file has no video in it.");
    const format = new mb.Mp4OutputFormat({ fastStart: "in-memory" });
    const target = new mb.BufferTarget();
    output = new mb.Output({ format, target });

    // Sound is copied as recorded in both versions: no phone has to re-encode it.
    const audio: InputAudioTrack | null = await input.getPrimaryAudioTrack();
    const audioCodec = audio ? await audio.getCodec() : null;
    const audioConfig = audio ? await audio.getDecoderConfig() : null;
    const sound =
      audio && audioCodec && audioConfig && format.getSupportedAudioCodecs().includes(audioCodec)
        ? { source: new mb.EncodedAudioPacketSource(audioCodec), sink: new mb.EncodedPacketSink(audio), config: audioConfig }
        : null;

    const total = clips.reduce((sum, c) => sum + c.to - c.from, 0);
    const report = (done: number) => onProgress?.(Math.min(1, done / total));
    let soundEnd = 0;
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
      }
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
      for (const wanted of clips) {
        const clip = { ...wanted, from: Math.max(wanted.from, begins) };
        if (clip.to <= clip.from) continue;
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
      }
    }
    if (at <= 0) throw new ReelError("No video was found at the tagged moments.");
    signal?.throwIfAborted();
    await output.finalize();
    signal?.throwIfAborted();
    onProgress?.(1);
    return { blob: new Blob([target.buffer!], { type: "video/mp4" }), seconds: at, hasSound: soundEnd > 0 };
  } catch (e) {
    if (output && output.state !== "finalized") await output.cancel().catch(() => {});
    throw e;
  } finally {
    input.dispose();
  }
}
