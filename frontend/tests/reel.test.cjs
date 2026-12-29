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
  assert.deepEqual(plain(loadReel(key)), { teams: TEAMS, moments: [moment(4)] });
  assert.equal(loadReel('other|5'), null);
  store.set('pitchlens-reels', JSON.stringify({ [key]: { teams: TEAMS, moments: [moment(4), { id: 'x', t: 'no' }, null, moment(5, 'other')] } }));
  assert.equal(loadReel(key).moments.length, 1);
  store.set('pitchlens-reels', 'not json');
  assert.equal(loadReel(key), null);
  assert.equal(load({ localStorage: { getItem: () => null, setItem() { throw new Error('full'); } } }).saveReel(key, { teams: TEAMS, moments: [] }), false);
});
