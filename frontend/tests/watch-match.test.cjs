const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const ts = require('typescript');

/**
 * The page's own code watches a made-up match from beginning to end. Only the video, the connection and the AI are
 * stand-ins, and an hour takes a few seconds.
 */
const FASTER = 1000;
const began = Date.now();
const realTimeout = setTimeout;
const pause = (seconds) => new Promise((done) => realTimeout(done, (seconds * 1000) / FASTER));
class FastDate extends Date { static now() { return began + (Date.now() - began) * FASTER; } }

const stored = new Map();
globalThis.localStorage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => void stored.set(k, v) };
globalThis.HTMLCanvasElement = class {};

/** What cannot be read: `broken(t)` says so for a time, whenever it is asked. */
let video;
const mediabunny = {
  ALL_FORMATS: [], BlobSource: class {}, EncodedPacketSink: class { async getKeyPacket() { return null; } },
  Input: class { getPrimaryVideoTrack() { return { canDecode: async () => true, getDisplayWidth: async () => 1920, getDisplayHeight: async () => 1080 }; } dispose() {} },
  CanvasSink: class {
    constructor(_track, { width }) { this.bytes = width > 700 ? video.large : video.small; }
    async *canvasesAtTimestamps(times) {
      for (const t of times) {
        video.reads++;
        if (video.broken(t)) throw new Error('decoder');
        yield { timestamp: t, canvas: { convertToBlob: async () => new Blob([Buffer.alloc(this.bytes)]) } };
      }
    }
  },
};
/** The connection and the AI behind it. `on(question)` may answer in its place. */
let line;
async function fetchIt(url, { method = 'GET', body } = {}) {
  await pause(0.05);
  const at = new URL(url, 'https://pitchlens.example');
  const name = at.searchParams.get('answer');
  if (line.down()) throw new TypeError('no connection');
  if (method === 'GET' && !name) return Response.json({ available: true });
  if (name) return line.kept.has(name) ? line.kept.get(name)() : Response.json({ code: 'unknown' }, { status: 404 });
  const pictures = body.getAll('picture');
  const question = { step: at.searchParams.get('step'), times: JSON.parse(body.get('times')), kits: JSON.parse(body.get('kits')), hint: body.get('hint'), bytes: pictures.reduce((sum, p) => sum + p.size, 0) };
  const seconds = question.bytes / line.speed;
  if (!line.takes) line.asked.push(question);
  const patience = at.searchParams.has('hold') ? 300 : 240;
  await pause(Math.min(seconds, patience));
  if (seconds > patience) {
    line.late++;
    throw new DOMException('hung up', 'AbortError');
  }
  question.arrived = true;
  const came = FastDate.now();
  const said = () => line.on(question) ?? Response.json(ai(question), { headers: { 'x-pitchlens-waited': '1' } });
  if (!line.takes) return said();
  // Like the site: a question has a name, is worked on once, and the page hears "still working" after 25 seconds.
  const hash = createHash('sha256').update(questionHead(question.step, question.times, question.kits, question.hint, pictures.map((p) => p.size)));
  for (const p of pictures) hash.update(Buffer.from(await p.arrayBuffer()));
  const own = hash.digest('hex');
  if (!line.kept.has(own) || line.kept.get(own).failed) {
    line.asked.push(question);
    const ready = FastDate.now() + line.takes * 1000;
    const answer = said();
    const tell = () => (FastDate.now() < ready ? Response.json({ working: true }, { status: 202 }) : answer.clone());
    line.kept.set(own, tell);
    realTimeout(() => { tell.failed = !answer.ok; }, (line.takes * 1000) / FASTER);
  }
  await pause(at.searchParams.has('hold') ? line.takes : Math.min(line.takes, 25));
  const { status, body: words } = line.kept.get(own)();
  // From this the page knows how long the sending took.
  return new Response(words, { status, headers: { 'x-pitchlens-waited': `${Math.max(1, FastDate.now() - came)}` } });
}

const cache = {};
const load = (file) => {
  if (cache[file]) return cache[file];
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const exports = (cache[file] = {});
  new Function('exports', 'require', 'setTimeout', 'fetch', 'Date', code)(
    exports,
    (name) => (name === 'mediabunny' ? mediabunny : name.startsWith('./') ? load(path.join(path.dirname(file), `${name}.ts`)) : require(name)),
    (f, ms) => realTimeout(f, ms / FASTER), fetchIt, FastDate,
  );
  return exports;
};
const { watchMatch, paidFor, WatchError } = load('lib/reel/watch.ts');
const { finalScore } = load('lib/reel/reel.ts');
const { questionHead, statRows, unfinished } = load('lib/reel/watched.ts');

/** What really happens. `unseen`: only a closer look shows it, not the first watch. */
const MATCH = [
  { t: 60, kind: 'kick_off', team: 'A' },
  { t: 300, kind: 'goal', team: 'A' }, { t: 345, kind: 'kick_off', team: 'B' },
  { t: 500, kind: 'shot', team: 'B' },
  { t: 700, kind: 'save', team: 'A' },
  { t: 900, kind: 'corner', team: 'B' }, { t: 905, kind: 'goal', team: 'B', unseen: true }, { t: 950, kind: 'kick_off', team: 'A' },
  { t: 1100, kind: 'free_kick', team: 'A' },
  { t: 1300, kind: 'save', team: 'B', unseen: true }, // people shouted
  { t: 1500, kind: 'goal', team: 'A', unseen: true }, { t: 1548, kind: 'kick_off', team: 'B' }, // only the kick-off gives it away
  { t: 1700, kind: 'shot', team: 'A' },
  ...[1900, 1935, 1970, 2005].map((t) => ({ t, kind: 'penalty', team: 'A' })),
];
const DURATION = 2100;
const kickedIn = [1900, 1970];
const ball = Array.from({ length: 34 }, (_, i) => ({ from: 80 + i * 50, to: 110 + i * 50, team: i % 3 ? 'A' : 'B' }));
function ai({ step, times }) {
  const [from, to] = [times[0], times.at(-1)];
  const middle = times.length === 19 ? times[6] : (from + to) / 2;
  if (step === 'kits') return { football: true, a: { kit: 'yellow', colour: 'Yellow' }, b: { kit: 'black', colour: 'Black' } };
  if (step === 'stretch')
    return {
      events: MATCH.filter((e) => !e.unseen && e.t >= from && e.t < to + 1.5).map(({ t, kind, team }) => ({ t, kind, team, note: kind })),
      ball: ball.filter((b) => b.to > from && b.from < to),
    };
  const seen = MATCH.map((e) => (e.kind === 'penalty' ? { ...e, kind: kickedIn.includes(e.t) ? 'goal' : 'save' } : e))
    .filter((e) => ['goal', 'shot', 'save'].includes(e.kind) && e.t >= from && e.t <= to)
    .sort((a, b) => Math.abs(a.t - middle) - Math.abs(b.t - middle))[0];
  if (seen) return { what: seen.kind, t: seen.t, team: seen.team, sure: true };
  // Both teams are walking back.
  const before = MATCH.find((e) => e.kind === 'goal' && e.t < from && e.t > from - 40);
  return before ? { what: 'earlier_goal', t: from, team: before.team, sure: true } : { what: 'nothing', t: middle, team: 'A', sure: true };
}

let key = 0;
const watch = (paid = paidFor(`match ${++key}.mp4|1`, ['#e5484d', '#3b82f6']), more = {}) =>
  watchMatch(new Blob([]), DURATION, { code: 'x', paid, loud: Promise.resolve([1300]), ...more });
const times = (moments, kind) => moments.filter((m) => m.kind === kind).map((m) => [m.t, m.side]);
/** No question was put twice, counting those that arrived. */
const asOften = () => {
  const n = {};
  for (const q of line.asked.filter((x) => x.arrived)) n[`${q.step} ${q.times[0]}`] = (n[`${q.step} ${q.times[0]}`] ?? 0) + 1;
  return Math.max(...Object.values(n));
};
/** The match as it was. */
function whole({ watched, moments, kickOff, done, refused }) {
  assert.deepEqual(finalScore(moments), [2, 1]);
  assert.deepEqual(times(moments, 'goal'), [[300, 0], [905, 1], [1500, 0]]);
  assert.deepEqual(times(moments, 'chance'), [[500, 1], [1700, 0]]);
  assert.deepEqual(times(moments, 'save'), [[700, 1], [1300, 0]]); // the goalkeeper's side
  assert.deepEqual(times(moments, 'kept').map(([t]) => t), [1900, 1935, 1970, 2005]);
  assert.deepEqual(times(moments, 'found'), []);
  assert.equal(kickOff, 60);
  assert.deepEqual([done, refused, watched.missed, watched.unlooked], [true, null, [], []]);
}

beforeEach(() => {
  stored.clear();
  video = { broken: () => false, reads: 0, small: 28_000, large: 59_000 };
  line = { down: () => false, speed: Infinity, asked: [], kept: new Map(), takes: 0, late: 0, on: () => null };
});

test('a whole match comes out as it was: score, sides, numbers, minutes, and a shoot-out that does not count', async () => {
  const seen = await watch();
  whole(seen);
  assert.deepEqual(seen.watched.unread, []);
  const rows = Object.fromEntries(statRows(seen.watched, seen.moments).map((r) => [r.label, r.values]));
  // 22 of 34 spells. Between two stretches a second and a half falls out.
  assert.ok(Math.abs(rows.Possession[0] - 65) <= 1, `${rows.Possession}`);
  assert.deepEqual({ ...rows, Possession: 0 }, { Possession: 0, Shots: [4, 3], 'On target': [3, 2], Saves: [1, 1], Corners: [0, 1], 'Free kicks': [1, 0] });
  assert.equal(asOften(), 1);
  // The page never tells more than that there was a sign of a goal: a leading question gets a wrong answer.
  assert.ok(line.asked.some((q) => /a kick-off was seen at 1548 s, so either .* or a half began/.test(q.hint)));
  assert.ok(line.asked.some((q) => q.hint === '1300 s, people shouted here'));
});

test('a phone that is locked for a while loses nothing of the match', async () => {
  let until = 0;
  // The decoder is taken away in the middle of the first watch, and again during the closer looks.
  video.broken = () => {
    if ([700, 1500].includes(video.reads)) until = FastDate.now() + 40_000;
    return FastDate.now() < until;
  };
  const seen = await watch();
  whole(seen);
  assert.deepEqual(seen.watched.unread, []);
});

test('a damaged spot in the file costs that spot only, and the page can say where', async () => {
  video.broken = (t) => t >= 1000 && t < 1040;
  const seen = await watch();
  whole(seen);
  assert.deepEqual(seen.watched.unread.map((s) => s.map(Math.round)), [[1001, 1041]]);
});

test('ten minutes without a connection are waited out, and nothing is sent or paid for twice', async () => {
  let from = Infinity;
  line.on = () => { if (line.asked.length >= 9 && from === Infinity) from = FastDate.now(); return null; };
  line.down = () => FastDate.now() > from && FastDate.now() < from + 600_000;
  const said = [];
  whole(await watch(undefined, { onProgress: (_, doing) => said.push(doing) }));
  assert.ok(said.some((s) => /No connection. It carries on by itself/.test(s)));
  assert.equal(asOften(), 1);
});

test('over a slow line the questions get smaller until they arrive', async () => {
  line.speed = 9000; // 72 kbit/s: a full question would take five minutes, longer than the host waits
  const seen = await watch();
  whole(seen);
  assert.equal(asOften(), 1);
  assert.ok(line.late <= 2, `${line.late} given up`);
  assert.ok(Math.max(...line.asked.filter((q) => q.step === 'stretch').map((q) => q.bytes)) < 700_000);
});

test('a question the AI cannot answer is tried twice, then only if a person wants it, and does not hold the match up', async () => {
  const no = (q) => (q.step === 'stretch' && q.times[0] === 1050) || (q.step === 'look' && /^500 s/.test(q.hint));
  line.on = (q) => (no(q) ? Response.json({ code: 'unusable', detail: 'x' }, { status: 502 }) : null);
  const paid = paidFor('hopeless.mp4|1', ['#e5484d', '#3b82f6']);
  const seen = await watch(paid);
  assert.deepEqual([line.asked.filter(no).length, seen.done, seen.refused], [4, true, null]);
  assert.deepEqual(seen.watched.missed.map((s) => s.map(Math.round)), [[1050, 1200]]);
  // Nobody has looked at that shot closely: it counts as the first watch noted it.
  assert.deepEqual(times(seen.moments, 'chance'), [[500, 1], [1700, 0]]);
  assert.equal(unfinished(seen.watched, seen.moments).unlooked, 0);
  const before = line.asked.length;
  await watch(paid);
  assert.equal(line.asked.length, before);
  paid.hopeless = [];
  line.on = () => null;
  whole(await watch(paid));
  assert.equal(line.asked.length, before + 2);
});

test('when the credit runs out, what is there is kept, possible goals become questions, and the next try only asks for the rest', async () => {
  const off = () => Response.json({ code: 'off', detail: 'No credit left.' }, { status: 503 });
  // Nothing has been looked at closely yet.
  line.on = (q) => (q.step === 'look' ? off() : null);
  const paid = paidFor('credit.mp4|1', ['#e5484d', '#3b82f6']);
  const seen = await watch(paid);
  assert.ok(seen.refused instanceof WatchError);
  assert.equal(seen.done, false);
  // Three signs of a goal: one noted, two kick-offs nothing explains. And the shots, as they were noted.
  assert.deepEqual(times(seen.moments, 'found').slice(0, 1), [[300, 0]]);
  assert.ok(seen.moments.filter((m) => m.kind === 'found').every((m) => m.after));
  assert.deepEqual(times(seen.moments, 'chance').map(([t]) => t), [500, 1700]);
  assert.ok(unfinished(seen.watched, seen.moments).more);
  const stretches = line.asked.filter((q) => q.step === 'stretch').length;
  line.on = () => null;
  whole(await watch(paid));
  assert.equal(line.asked.filter((q) => q.step === 'stretch').length, stretches);
});

test('Stop stops, and the next try goes on from there', async () => {
  const stop = new AbortController();
  line.on = () => { if (line.asked.length >= 6) stop.abort(); return null; };
  const paid = paidFor('stop.mp4|1', ['#e5484d', '#3b82f6']);
  await assert.rejects(watch(paid, { signal: stop.signal }));
  const kept = Object.keys(paid.answers).length;
  assert.ok(kept >= 4, `${kept}`);
  line.on = () => null;
  whole(await watch(paid));
});

for (const [what, code, tries] of [['fails', 'retry', 16], ['has no useful answer', 'unusable', 2]])
  test(`an AI that ${what} only after a while is not asked for ever`, async () => {
    line.takes = 40;
    const bad = (q) => q.step === 'stretch' && q.times[0] === 1050;
    line.on = (q) => (bad(q) ? Response.json({ code, detail: 'x' }, { status: 502 }) : null);
    const seen = await watch();
    const asked = line.asked.filter(bad).length;
    assert.ok(code === 'unusable' ? asked === tries : asked <= tries, `asked ${asked} times`);
    assert.deepEqual(seen.watched.missed.map((s) => s.map(Math.round)), [[1050, 1200]]);
  });

test('what looks like a goal before the first kick-off anybody saw is a question, not nothing', async () => {
  // Filming began in the middle of a match: the first kick-off seen is the one after a goal.
  const early = (look) => (q) => {
    const has = (t) => q.times[0] <= t && q.times.at(-1) >= t;
    if (q.step === 'stretch') return Response.json({ events: has(100) ? [{ t: 100, kind: 'kick_off', team: 'B', note: 'restart' }] : [], ball: has(20) ? [{ from: 20, to: 38, team: 'A' }] : [] });
    return q.step === 'look' ? Response.json(has(60) ? look : { what: 'nothing', t: 70, team: 'A', sure: true }) : null;
  };
  for (const look of [{ what: 'goal', sure: true }, { what: 'goal', sure: false }, { what: 'earlier_goal', sure: true }]) {
    line.on = early({ t: 60, team: 'A', ...look });
    const { moments, kickOff } = await watch(undefined, { loud: Promise.resolve([60]) });
    assert.equal(kickOff, 100);
    assert.deepEqual(moments.map((m) => m.kind), ['found'], look.what);
  }
  // A shot in the warm-up is still nothing.
  line.on = early({ t: 60, team: 'A', what: 'shot', sure: true });
  assert.deepEqual((await watch(undefined, { loud: Promise.resolve([60]) })).moments, []);
});

for (const [when, first, second] of [['on a line that became slow', Infinity, 20_000], ['on a slow line', 20_000, 20_000], ['on a line that became fast', 20_000, Infinity]])
  test(`after the page was closed in the middle, what was under way is not paid for again ${when}`, async () => {
    for (const step of ['stretch', 'look']) {
      stored.clear();
      Object.assign(line, { takes: 60, speed: first, asked: [], kept: new Map() });
      const stop = new AbortController();
      line.on = () => { if (line.asked.filter((q) => q.step === step).length === 6) stop.abort(); return null; };
      const video = `closed ${when} ${step}.mp4|1`;
      await assert.rejects(watch(paidFor(video, ['#e5484d', '#3b82f6']), { signal: stop.signal }));
      line.on = () => null;
      line.speed = second;
      // Only what is stored on the device is left.
      const paid = JSON.parse(stored.get('pitchlens-watched')).find((p) => p.key === video);
      whole(await watch(paid));
      const stretches = line.asked.filter((q) => q.step === 'stretch').flatMap((q) => q.times);
      assert.equal(new Set(stretches).size, stretches.length, 'part of the match was paid for twice');
      const looks = line.asked.filter((q) => q.step === 'look').map((q) => q.hint);
      assert.equal(new Set(looks).size, looks.length, 'a look was paid for twice');
    }
  });

test('a match on a line that becomes weak is finished also after the server has lost a question', async () => {
  line.takes = 40;
  let lost = null;
  // Taken, and then never heard of again.
  line.kept.has = (name) => Map.prototype.has.call(line.kept, name) && name !== lost;
  line.on = () => {
    if (lost === null && line.asked.length === 4) realTimeout(() => { lost = [...line.kept.keys()][3]; realTimeout(() => { lost = ''; line.speed = 9000; }, 40); }, 26);
    return null;
  };
  const seen = await watch();
  whole(seen);
  assert.equal(lost, '');
  assert.ok(line.late <= 5, `${line.late} uploads were given up`); // those that were out when it became weak
});
