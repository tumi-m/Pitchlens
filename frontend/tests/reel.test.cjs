const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(extra = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../lib/reel/reel.ts'), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, ...extra });
  return exports;
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const moment = (t, kind = 'goal', side = 0, player = '') => ({ id: `m${t}`, t, kind, side, player });
const TEAMS = ['Reds', 'Mint'];

test('clips overlap into one, stay inside the video and keep match order', () => {
  const { clipsFor, reelSeconds } = load();
  const clips = clipsFor([moment(100), moment(3), moment(106), moment(598)], 600);
  assert.deepEqual(plain(clips.map((c) => [c.from, c.to, c.moments.length])), [[0, 8, 1], [91, 111, 2], [589, 600, 1]]);
  assert.equal(reelSeconds(clips), 39);
  assert.equal(clipsFor([], 600).length, 0);
  assert.equal(clipsFor([moment(50)], 0).length, 0);
});

test('the score counts goals only, from the moment each is scored', () => {
  const { scoreAt, finalScore, captionAt, clipsFor } = load();
  const all = [moment(10), moment(20, 'save', 1), moment(30, 'goal', 1, 'Sipho'), moment(36, 'chance', 0)];
  assert.deepEqual(plain(scoreAt(all, 9.9)), [0, 0]);
  assert.deepEqual(plain(scoreAt(all, 30)), [1, 1]);
  assert.deepEqual(plain(finalScore(all)), [1, 1]);
  const clip = clipsFor(all.slice(2), 600)[0];
  assert.equal(captionAt(clip, 22, TEAMS), 'Goal · Sipho');
  assert.equal(captionAt(clip, 36, TEAMS), 'Chance · Reds');
});

test('the summary names scorers and the file name is safe', () => {
  const { reelSummary, reelFileName } = load();
  const text = reelSummary({ teams: TEAMS, moments: [moment(1, 'goal', 0, 'Thabo'), moment(2, 'goal', 0, 'Thabo'), moment(3, 'goal', 1), moment(4, 'save', 1, 'Lee')] });
  assert.equal(text, 'Reds 2–1 Mint\nReds: Thabo ×2');
  assert.equal(reelFileName(['A/B', '../C']), 'AB-vs-C-highlights.mp4');
  assert.equal(reelFileName(['/', '/']), 'vs-highlights.mp4');
});

test('tags are saved per file, malformed ones are dropped, a refusing browser is reported', () => {
  const store = new Map();
  const localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const { saveReel, loadReel, reelKey } = load({ localStorage });
  const key = reelKey({ name: 'a.mp4', size: 5 });
  assert.equal(saveReel(key, { teams: TEAMS, moments: [moment(4)] }), true);
  // Saved before teams had colours: the defaults.
  assert.deepEqual(plain(loadReel(key)), { teams: TEAMS, colours: ['#e5484d', '#3b82f6'], moments: [moment(4)], kickOff: 0 });
  for (const [saved, back] of [[312, 312], [-5, 0], ['9', 0], [null, 0]]) {
    saveReel(key, { teams: TEAMS, moments: [], kickOff: saved });
    assert.equal(loadReel(key).kickOff, back);
  }
  saveReel(key, { teams: TEAMS, colours: ['#FACC15', '#16181d'], moments: [] });
  assert.deepEqual(plain(loadReel(key).colours), ['#FACC15', '#16181d']);
  for (const bad of [['red', '#16181d'], [7, '#16181d'], [null, '#16181d'], ['#fff"><b>', '#16181d']]) {
    saveReel(key, { teams: TEAMS, colours: bad, moments: [] });
    assert.deepEqual(plain(loadReel(key).colours), ['#e5484d', '#16181d']);
  }
  assert.equal(loadReel('other|5'), null);
  store.set('pitchlens-reels', JSON.stringify({ [key]: { teams: TEAMS, moments: [moment(4), { id: 'x', t: 'no' }, null, moment(5, 'other')] } }));
  assert.equal(loadReel(key).moments.length, 1);
  store.set('pitchlens-reels', 'not json');
  assert.equal(loadReel(key), null);
  assert.equal(load({ localStorage: { getItem: () => null, setItem() { throw new Error('full'); } } }).saveReel(key, { teams: TEAMS, moments: [] }), false);
});

test('the score reacts to a goal for 1.2 s: up at once, then easing back', () => {
  const { goalPop } = load();
  for (const t of [-5, 0, 1.2, 60, NaN]) assert.equal(goalPop(t), 0);
  assert.ok(Math.abs(goalPop(0.15) - 1) < 1e-9);
  assert.ok(goalPop(0.05) > 0.4);
  let last = 1;
  for (let t = 0.16; t < 1.2; t += 0.02) {
    assert.ok(goalPop(t) <= last && goalPop(t) >= 0);
    last = goalPop(t);
  }
  assert.ok(last < 0.02);
});

test('a clip is replayed once, around its last goal, and never past its ends', () => {
  const { clipsFor, replayFor } = load();
  const plan = (moments, duration = 600) => clipsFor(moments, duration).map((c) => {
    const r = replayFor(c);
    return r && [r.from, r.to, r.goal.t];
  });
  assert.deepEqual(plain(plan([moment(100), moment(106), moment(108, 'save'), moment(300, 'chance')])), [[103, 107.5, 106], null]);
  assert.deepEqual(plain(plan([moment(1)])), [[0, 2.5, 1]]);
  assert.deepEqual(plain(plan([moment(599.5)])), [[596.5, 600, 599.5]]);
});

test('the length counts both cards and every replay at half speed', () => {
  const { clipsFor, shareSeconds } = load();
  const clips = clipsFor([moment(100), moment(300, 'save')], 600);
  assert.ok(Math.abs(shareSeconds(clips) - (1.6 + 28 + 9 + 3)) < 1e-9);
  assert.ok(Math.abs(shareSeconds(clips, { replays: false }) - (1.6 + 28 + 3)) < 1e-9);
  assert.equal(shareSeconds(clips, { extras: false }), 28);
  assert.equal(shareSeconds([]), 0);
});

test('two lists share the lines, and one leaves the other what it does not need', () => {
  const { shareLines } = load();
  assert.deepEqual([[[4, 0], 7], [[12, 0], 7], [[0, 9], 7], [[10, 10], 7], [[2, 9], 7], [[1, 1], 7]].map(([need, lines]) => plain(shareLines(need, lines))),
    [[4, 0], [7, 0], [0, 7], [4, 3], [2, 5], [1, 1]]);
});

test('minutes, scorers and long lists', () => {
  const { minuteOf, scorersOf, flow } = load();
  assert.deepEqual([0, 59.9, 60, 1350].map((t) => minuteOf(t)), ['1′', '1′', '2′', '23′']);
  // Filming began five minutes early; a tag from the warm-up is never minute 0 or less.
  assert.deepEqual([100, 300, 359.9, 360, 900].map((t) => minuteOf(t, 300)), ['1′', '1′', '1′', '2′', '11′']);
  assert.deepEqual(plain(scorersOf([moment(900, 'goal', 0, 'Lee')], 0, 300)), [{ name: 'Lee', minutes: '11′' }]);
  const goals = [moment(1350, 'goal', 0, ' Thabo '), moment(70, 'goal', 0), moment(80, 'goal', 1, 'Lee'), moment(90, 'save', 0, 'Sbu'), moment(2400, 'goal', 0, 'Thabo')];
  assert.deepEqual(plain(scorersOf(goals, 0)), [{ name: 'Goal', minutes: '2′' }, { name: 'Thabo', minutes: '23′ 41′' }]);
  const fits = (line) => line.length <= 12;
  assert.deepEqual(plain(flow(['aaaa', 'bbbb', 'cccc'], 2, fits)), ['aaaa, bbbb', 'cccc']);
  assert.deepEqual(plain(flow(['aaaa', 'bbbb', 'cccc', 'dddd', 'eeee'], 2, fits)), ['aaaa, bbbb', '+3 more']);
  assert.deepEqual(plain(flow([], 2, fits)), []);
});

test('text over every kit colour can be read', () => {
  const { KIT_COLOURS, DEFAULT_COLOURS, inkOn, luminance } = load();
  assert.equal(KIT_COLOURS.length, 8);
  for (const hex of [...KIT_COLOURS.map((k) => k.hex), ...DEFAULT_COLOURS]) {
    const [a, b] = [luminance(hex), luminance(inkOn(hex))].sort((x, y) => y - x);
    assert.ok((a + 0.05) / (b + 0.05) >= 3, hex);
  }
  assert.equal(inkOn('#f8fafc'), '#0a0c12');
  assert.equal(inkOn('#16181d'), '#ffffff');
});

// ------------------------------------------------ what is written on the pictures
/** The real drawing code on a canvas that notes the texts, with letters as wide as half their height. */
function draw(name, width, height, ...rest) {
  const reel = load();
  const source = fs.readFileSync(path.join(__dirname, '../lib/reel/graphics.ts'), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const graphics = {};
  new Function('require', 'exports', code)(() => reel, graphics);
  const texts = [];
  const size = (ctx) => Number(/(\d+)px/.exec(ctx.font)[1]);
  const own = {
    font: '10px x',
    measureText: (text) => ({ width: text.replace(/[\u2066-\u2069]/g, '').length * size(own) * 0.5 }),
    fillText: (text, x, y) => texts.push({ text, x, y, size: size(own), right: x + own.measureText(text).width }),
  };
  graphics[name](new Proxy(own, { get: (o, k) => o[k] ?? (() => {}) }), width, height, ...rest);
  return texts;
}
const COLOURS = ['#e5484d', '#3b82f6'];
const goals = (side, names, from = 0) => names.map((n, i) => moment(from + i * 60, 'goal', side, n));
const bare = (texts) => texts.map((t) => t.text.replace(/[\u2066-\u2069]/g, ''));
const SIX = ['Thandi Mokoena', 'Sipho Ndlovu', 'Lerato Dlamini', 'Kabelo Khumalo', 'Palesa Nkosi', 'Bongani Zulu'];
const isScorer = (text) => /′$|more$/.test(text);

test('the poster names every scorer while there is room, whichever side they play for', () => {
  for (const side of [0, 1]) for (const count of [4, 6]) {
    const texts = draw('drawClosing', 1080, 1350, { teams: ['Mamelodi Sundowns', 'Orlando Pirates'], colours: COLOURS, moments: goals(side, SIX.slice(0, count)) });
    assert.deepEqual(bare(texts).filter(isScorer), SIX.slice(0, count).map((n, i) => `${n} ${i + 1}′`));
  }
  // Both sides full: shared evenly, inside the picture and under the heading.
  const many = [...SIX, ...SIX.map((n) => `${n} Jr`)];
  for (const [w, h] of [[1080, 1350], [1280, 720], [720, 1280], [720, 720]]) {
    const texts = draw('drawClosing', w, h, { teams: ['Reds', 'Mint'], colours: COLOURS, moments: [...goals(0, many), ...goals(1, many, 1000)] });
    const at = texts.findIndex((t) => t.text === 'Mint');
    const [a, b] = [texts.slice(0, at), texts.slice(at)].map((part) => bare(part).filter(isScorer).length);
    assert.ok(a >= 1 && b >= 1 && Math.abs(a - b) <= 1, `${a} and ${b}`);
    assert.ok(texts.slice(1).every((t) => t.y > texts[0].y + t.size / 2 && t.y < h));
  }
});

test('a goal tagged at the very end is on the board in its own replay', () => {
  const goal = moment(19.99);
  const clip = { from: 10.99, to: 19.986653, moments: [goal] };
  const match = { teams: TEAMS, colours: COLOURS, moments: [goal] };
  const texts = bare(draw('drawOverlay', 1280, 720, match, clip, 18, load().replayFor(clip)));
  assert.ok(texts.includes('1–0'), texts.join('|'));
  assert.ok(bare(draw('drawOverlay', 1280, 720, match, clip, 18)).includes('0–0'));
});

test('a name written right to left keeps its minutes after it', () => {
  const name = 'محمد صلاح';
  const long = 'עומר '.repeat(8).trim();
  const texts = draw('drawClosing', 1080, 1350, { teams: TEAMS, colours: COLOURS, moments: [...goals(0, [name, name]), ...goals(1, [long])] }).map((t) => t.text);
  assert.ok(texts.includes(`\u2068${name}\u2069 1′ 2′`), texts.join('|'));
  // Shortened, the name still closes its isolate before the minutes.
  assert.ok(texts.some((t) => /^\u2068עומר .*…\u2069 1′$/.test(t)), texts.join('|'));
});

test('long team names are written whole on both cards, inside the picture', () => {
  const teams = ['Mamelodi Sundowns Academy Under Fourteen', 'Kaizer Chiefs Development Reserves Girls'];
  for (const [w, h] of [[720, 1280], [1080, 1350], [1280, 720], [720, 720]])
    for (const card of ['drawOpening', 'drawClosing']) {
      const texts = draw(card, w, h, { teams, colours: COLOURS, moments: [...goals(0, SIX), ...goals(1, SIX)] });
      for (const team of teams) assert.ok(bare(texts).join(' ').includes(team), `${card} ${w}x${h}: ${bare(texts).join('|')}`);
      const lines = texts.filter((t) => teams.some((team) => team.includes(t.text)));
      assert.ok(lines.every((t) => t.right <= w && t.size >= Math.min(w, h) * 0.05 && t.y > t.size / 2), JSON.stringify(lines));
      for (let i = 1; i < lines.length; i++) assert.ok(lines[i].y - lines[i - 1].y >= lines[i].size);
    }
  // One word that cannot be broken is still cut rather than drawn off the picture.
  const texts = draw('drawClosing', 720, 1280, { teams: ['W'.repeat(40), 'Mint'], colours: COLOURS, moments: [] });
  assert.ok(texts.some((t) => /^W+…$/.test(t.text)) && texts.every((t) => t.text === '0' || t.right <= 720));
});

test('a goal known only by its celebration gets a longer clip and no replay', () => {
  const { clipsFor, replayFor } = load();
  const [clip] = clipsFor([{ ...moment(100, 'goal', 0), after: true }], 200);
  assert.deepEqual([clip.from, clip.to], [70, 105]);
  assert.equal(replayFor(clip), null);
});
