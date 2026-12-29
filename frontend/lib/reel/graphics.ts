import {
  captionOf, finalScore, flow, goalPop, hasSide, inkOn, luminance, minuteOf, momentAt, scoreAt, scoreKnown, scorersOf, shareLines,
  type Clip, type ReelMatch, type Replay, type Side,
} from "./reel";

/** Everything drawn on the share reel and the poster. Only what the person tagged is ever shown. */
export type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const PANEL = "rgba(10,12,18,.84)";
const NIGHT = "#0b0e15";
const MUTED = "rgba(255,255,255,.72)";
const font = (weight: number, size: number) => `${weight} ${Math.round(size)}px system-ui, sans-serif`;

function fit(ctx: Context2D, text: string, max: number) {
  if (ctx.measureText(text).width <= max) return text;
  const letters = Array.from(text);
  while (letters.length > 1 && ctx.measureText(`${letters.join("")}…`).width > max) letters.pop();
  return `${letters.join("")}…`;
}

/** A team's colour. A black kit gets a thin edge, or it would vanish on the dark panels. */
function stripe(ctx: Context2D, colour: string, x: number, y: number, w: number, h: number) {
  ctx.fillStyle = colour;
  ctx.fillRect(x, y, w, h);
  if (luminance(colour) > 0.03) return;
  const line = Math.max(1, Math.round(w * 0.15));
  ctx.strokeStyle = "rgba(255,255,255,.55)";
  ctx.lineWidth = line;
  ctx.strokeRect(x + line / 2, y + line / 2, w - line, h - line);
}

/** The score top left, the moment bottom left; during a replay a tag top right. */
export function drawOverlay(
  ctx: Context2D, width: number, height: number, match: ReelMatch, clip: Clip, t: number, replay?: Replay,
) {
  const size = Math.round(Math.min(width, height) * 0.052);
  const pad = Math.round(size * 0.5);
  const margin = Math.round(size * 0.85);
  const box = Math.round(size * 1.8);
  const bar = Math.round(size * 0.28);
  // The panel shows all round a stripe, so a white kit still reads against a bright sky.
  const edge = Math.max(2, Math.round(size * 0.08));
  const panel = (x: number, y: number, w: number) => {
    ctx.fillStyle = PANEL;
    ctx.fillRect(x - edge, y - edge, w + edge * 2, box + edge * 2);
  };
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const middle = margin + box / 2;

  // Declared for the replay tag too, which sits under the bar on upright video.
  const upright = width < height;
  if (scoreKnown(match.moments)) {
    // The goal is already on the board when its replay runs: the score does not go back.
    // One tagged at the very end can lie a hair after the clip's own end.
    const score = scoreAt(match.moments, replay ? Math.max(clip.to, replay.goal.t) : t).join("–");
    const goal = replay ? undefined : match.moments.filter((m) => m.kind === "goal" && m.t <= t).sort((a, b) => b.t - a.t)[0];
    const pop = goal ? goalPop(t - goal.t) : 0;

    ctx.font = font(700, size * 1.08);
    // As wide as zeros: the bar must not shift when a 0 becomes a 1.
    const cell = Math.round(ctx.measureText(score.replace(/\d/g, "0")).width + pad * 2);
    ctx.font = font(600, size);
    // Upright videos are narrow: the bar may fill the line, and the replay tag goes under it.
    const room = (width - margin * 2 - cell - (bar + pad * 2) * 2) * (upright ? 1 : 0.55);
    // A short name leaves its room to a long one.
    const needs = match.teams.map((name) => ctx.measureText(name).width);
    const names = match.teams.map((name, i) => fit(ctx, name, Math.max(room / 2, room - needs[1 - i])));
    const wide = names.map((name) => Math.round(ctx.measureText(name).width) + bar + pad * 2);
    const scoreX = margin + wide[0];
    const end = scoreX + cell + wide[1];
    panel(margin, margin, end - margin);
    stripe(ctx, match.colours[0], margin, margin, bar, box);
    stripe(ctx, match.colours[1], end - bar, margin, bar, box);
    ctx.fillStyle = "#fff";
    ctx.fillText(names[0], margin + bar + pad, middle);
    ctx.fillText(names[1], scoreX + cell + pad, middle);

    ctx.save();
    ctx.translate(scoreX + cell / 2, middle);
    ctx.scale(1 + pop * 0.26, 1 + pop * 0.26);
    ctx.fillStyle = "#262b38";
    ctx.fillRect(-cell / 2, -box / 2, cell, box);
    let ink = "#fff";
    if (goal && pop > 0) {
      const flash = Math.min(1, pop * 1.5);
      ctx.globalAlpha = flash;
      ctx.fillStyle = match.colours[goal.side];
      ctx.fillRect(-cell / 2, -box / 2, cell, box);
      ctx.globalAlpha = 1;
      if (flash > 0.5) ink = inkOn(match.colours[goal.side]);
    }
    ctx.font = font(700, size * 1.08);
    ctx.textAlign = "center";
    ctx.fillStyle = ink;
    ctx.fillText(score, 0, 0);
    ctx.restore();
  }

  const moment = replay?.goal ?? momentAt(clip, t);
  const low = height - margin - box;
  ctx.font = font(600, size);
  const minute = minuteOf(moment.t, match.kickOff);
  const minuteWidth = Math.round(ctx.measureText(minute).width);
  const caption = fit(ctx, captionOf(moment, match.teams), width * 0.72 - minuteWidth - bar - pad * 3);
  // No stripe and no words for what nobody has said.
  const mark = hasSide(moment) ? bar : 0;
  panel(margin, low, mark + pad * (caption ? 3 : 2) + minuteWidth + ctx.measureText(caption).width);
  if (mark) stripe(ctx, match.colours[moment.side], margin, low, bar, box);
  ctx.fillStyle = MUTED;
  ctx.fillText(minute, margin + mark + pad, low + box / 2);
  ctx.fillStyle = "#fff";
  if (caption) ctx.fillText(caption, margin + mark + pad * 2 + minuteWidth, low + box / 2);

  ctx.textAlign = "right";
  if (replay) {
    ctx.font = font(600, size * 0.8);
    const w = Math.round(ctx.measureText("Replay").width + pad * 2);
    const h = Math.round(box * 0.8);
    const y = upright ? margin * 1.6 + box : margin;
    ctx.fillStyle = "#fff";
    ctx.fillRect(width - margin - w, y, w, h);
    ctx.fillStyle = NIGHT;
    ctx.fillText("Replay", width - margin - pad, y + h / 2);
  }
  ctx.font = font(500, size * 0.55);
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,.7)";
  ctx.shadowBlur = size * 0.2;
  ctx.fillStyle = "rgba(255,255,255,.85)";
  ctx.fillText("Pitchlens", width - margin, low + box / 2);
  ctx.restore();
}

/** The ground of every card: night, with the two kits as a sash across the top right corner, `reach` hundredths wide. */
function drawGround(ctx: Context2D, width: number, height: number, colours: [string, string], reach: number) {
  const u = Math.min(width, height) / 100;
  ctx.fillStyle = NIGHT;
  ctx.fillRect(0, 0, width, height);
  const sash = (colour: string, far: number, thick: number) => {
    const corner = (d: number) => [width - d * u, 0, width, d * u] as const;
    const [x1, y1, x2, y2] = corner(far);
    const [x3, y3, x4, y4] = corner(far - thick);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x4, y4);
    ctx.lineTo(x3, y3);
    ctx.closePath();
    ctx.fillStyle = colour;
    ctx.fill();
    if (luminance(colour) > 0.03) return;
    ctx.strokeStyle = "rgba(255,255,255,.35)";
    ctx.lineWidth = u * 0.3;
    ctx.stroke();
  };
  sash(colours[0], reach, reach * 0.23);
  sash(colours[1], reach * 0.7, reach * 0.23);
}

const LEADING = 1.04;

/** A name in as few lines as fit, broken between words only. */
function wrap(ctx: Context2D, name: string, max: number) {
  const rows: string[] = [];
  for (const word of name.split(/\s+/)) {
    const joined = `${rows[rows.length - 1]} ${word}`;
    if (rows.length && ctx.measureText(joined).width <= max) rows[rows.length - 1] = joined;
    else rows.push(word);
  }
  return rows;
}

/**
 * Both names at one size, whole: on one line down to about half of `size`, then on two,
 * then on three. The end of a long name is often what tells two teams of one club apart.
 */
function layNames(ctx: Context2D, names: string[], size: number, max: number) {
  let rows: string[][] = [];
  let at = size;
  for (const [lines, largest, smallest] of [[1, 1, 0.52], [2, 0.52, 0.47], [3, 0.52, 0.43]])
    for (let scale = largest; scale > smallest - 0.001; scale -= 0.01) {
      at = Math.floor(size * scale);
      ctx.font = font(700, at);
      rows = names.map((name) => wrap(ctx, name, max));
      if (rows.every((r) => r.length <= lines && r.every((text) => ctx.measureText(text).width <= max))) return { size: at, rows };
    }
  return { size: at, rows: rows.map((r) => [...r.slice(0, 2), ...(r.length > 2 ? [r.slice(2).join(" ")] : [])].map((text) => fit(ctx, text, max))) };
}

function drawName(ctx: Context2D, rows: string[], size: number, x: number, middle: number) {
  ctx.font = font(700, size);
  ctx.fillStyle = "#fff";
  rows.forEach((text, i) => ctx.fillText(text, x, middle + (i - (rows.length - 1) / 2) * size * LEADING));
}

export function drawOpening(ctx: Context2D, width: number, height: number, match: ReelMatch) {
  const u = Math.min(width, height) / 100;
  const margin = u * 9;
  const bar = u * 2.4;
  const left = margin + bar + u * 4;
  drawGround(ctx, width, height, match.colours, 46);
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const names = layNames(ctx, match.teams, u * 14, width - left - margin);
  const tall = names.rows.map((rows) => Math.max(u * 16, rows.length * names.size * LEADING));
  let y = height - margin - u * 16 - tall[0] - tall[1];
  for (const side of [0, 1] as const) {
    stripe(ctx, match.colours[side], margin, y, bar, tall[side]);
    drawName(ctx, names.rows[side], names.size, left, y + tall[side] / 2);
    y += tall[side] + u * 3;
  }
  ctx.font = font(500, u * 6.5);
  ctx.fillStyle = MUTED;
  ctx.fillText("Highlights", margin, height - margin - u * 3);
}

/** Full time: the score with each side's scorers. The last card of the reel, and the poster. */
export function drawClosing(ctx: Context2D, width: number, height: number, match: ReelMatch) {
  const u = Math.min(width, height) / 100;
  const margin = u * 9;
  const bar = u * 2.4;
  const left = margin + bar + u * 4;
  const score = finalScore(match.moments);
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const numeral = font(700, u * 17);
  ctx.font = numeral;
  const max = width - left - margin - Math.max(...score.map((n) => ctx.measureText(String(n)).width)) - u * 5;
  const names = layNames(ctx, match.teams, u * 12, max);
  const small = u * 5.4;
  const line = u * 7;
  const head = names.rows.map((rows) => Math.max(u * 15, rows.length * names.size * LEADING + u * 2));
  const gap = u * 4;
  const foot = u * 8;
  const room = Math.max(2, Math.floor((height - margin * 2 - u * 11 - foot - head[0] - head[1] - gap) / line));
  ctx.font = font(500, small);
  const list = (side: Side, lines: number) =>
    flow(
      scorersOf(match.moments, side, match.kickOff).map(({ name, minutes }) => {
        // A long name gives way before the minutes do. It is isolated: next to a name
        // written right to left, the minutes would jump to its other side.
        const tail = ` ${minutes}`;
        const who = fit(ctx, name, Math.max(max * 0.4, max - ctx.measureText(tail).width));
        return `\u2068${who}\u2069${fit(ctx, tail, max - ctx.measureText(who).width)}`;
      }),
      lines,
      (text) => ctx.measureText(text).width <= max,
    );
  const most = shareLines([list(0, Infinity).length, list(1, Infinity).length], room);
  const lists = [list(0, most[0]), list(1, most[1])];
  const tall = lists.map((rows, side) => head[side] + rows.length * line);
  let y = height - margin - foot - tall[0] - tall[1] - gap;
  // The sash stops short of the score, however long the lists push it up.
  drawGround(ctx, width, height, match.colours, Math.min(46, y / u + 3));
  ctx.font = font(600, u * 6.5);
  ctx.fillStyle = "#fff";
  ctx.fillText("Full time", margin, margin + u * 3);
  for (const side of [0, 1] as const) {
    stripe(ctx, match.colours[side], margin, y, bar, tall[side]);
    drawName(ctx, names.rows[side], names.size, left, y + head[side] / 2);
    ctx.textAlign = "right";
    ctx.font = numeral;
    ctx.fillText(String(score[side]), width - margin, y + head[side] / 2);
    ctx.textAlign = "left";
    ctx.font = font(500, small);
    ctx.fillStyle = MUTED;
    lists[side].forEach((text, i) => ctx.fillText(text, left, y + head[side] + line * (i + 0.4)));
    y += tall[side] + gap;
  }
  ctx.font = font(500, u * 3.8);
  ctx.fillText("Pitchlens", margin, height - margin - u * 1.5);
}

/** The full-time card as a picture to post. */
export async function posterBlob(match: ReelMatch, { width = 1080, height = 1350 } = {}): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("This browser could not draw the picture.");
  drawClosing(ctx, width, height, match);
  return new Promise((done, fail) =>
    canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error("This browser could not save the picture."))), "image/png"),
  );
}
