const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const compile = (file, extra = {}) => {
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, ...extra });
  return exports;
};
const W = compile('lib/reel/watched.ts');
const L = compile('lib/reel/listen.ts');
const plain = (v) => JSON.parse(JSON.stringify(v));
let n = 0;
const id = () => `m${++n}`;
const seen = (t, kind, team = 0, note = '') => ({ t, kind, team, note });

test('one event told twice counts once, for each team apart', () => {
  const kept = W.once([seen(100, 'corner'), seen(108, 'corner'), seen(110, 'corner', 1), seen(200, 'corner')]);
  assert.deepEqual(plain(kept.map((e) => [e.t, e.team])), [[100, 0], [110, 1], [200, 0]]);
});

test('possible goals are looked at first, a kick-off points at a goal nobody saw, and noise comes last', () => {
  const events = [seen(300, 'shot'), seen(500, 'goal'), seen(560, 'kick_off', 1), seen(900, 'kick_off'), seen(5, 'kick_off'), seen(700, 'corner')];
  const all = plain(W.candidates(events, [302, 1500], 10));
  // 302 is the shot again; the kick-off at 560 is explained by the goal; the one at 5 s starts the match.
  assert.deepEqual(all.map((c) => c.t), [300, 500, 704, 860, 1500]);
  assert.match(all[2].note, /corner/);
  assert.deepEqual(plain(W.candidates(events, [1500], 2)).map((c) => c.t), [500, 860]);
});

test('only a goal the AI is sure of reaches the score; a save belongs to the goalkeeper', () => {
  const m = plain(W.momentsFrom([
    { what: 'goal', t: 100, team: 1, sure: true }, { what: 'shot', t: 103, team: 1, sure: true },
    { what: 'goal', t: 400, team: 0, sure: false }, { what: 'save', t: 600, team: 0, sure: true },
    { what: 'nothing', t: 800, team: 0, sure: true },
  ], id));
  assert.deepEqual(m.map((x) => [x.kind, x.side, x.t]), [['goal', 1, 100], ['found', 0, 400], ['save', 1, 600]]);
});

test('one goal seen from two looks counts once, at the time seen best', () => {
  const m = plain(W.momentsFrom([
    { what: 'goal', t: 120, team: 1, sure: true, off: 20 }, { what: 'goal', t: 108, team: 1, sure: true, off: 0 },
    { what: 'goal', t: 170, team: 0, sure: true, off: 1 }, { what: 'shot', t: 150, team: 0, sure: true, off: 0 },
  ], id));
  assert.deepEqual(m.map((x) => [x.kind, x.side, x.t]), [['goal', 1, 108], ['chance', 0, 150], ['goal', 0, 170]]);
});

test('the numbers follow the moments, so a correction corrects them', () => {
  const watched = W.summarise([
    { events: [seen(10, 'corner')], ball: [{ from: 0, to: 60, team: 0 }] },
    { events: [seen(300, 'free_kick', 1)], ball: [{ from: 100, to: 140, team: 1 }, { from: 150, to: 140, team: 1 }] },
  ], 1);
  const m = (kind, side) => ({ id: id(), kind, side, t: 1, player: '' });
  const rows = (moments) => Object.fromEntries(plain(W.statRows(watched, moments)).map((r) => [r.label, r.values]));
  const before = rows([m('goal', 0), m('chance', 0), m('save', 1), m('found', 1)]);
  assert.deepEqual(before, { Possession: [60, 40], Shots: [3, 0], 'On target': [2, 0], Saves: [0, 1], Corners: [1, 0], 'Free kicks': [0, 1] });
  assert.deepEqual(rows([m('goal', 1)]).Shots, [0, 1]);
});

test('possession is left out when hardly any of the ball was seen', () => {
  const watched = W.summarise([{ events: [], ball: [{ from: 0, to: 30, team: 0 }] }], 1);
  assert.ok(!W.statRows(watched, []).some((r) => r.label === 'Possession'));
});

test('listening finds shouts, not single bangs, in quiet and in noisy recordings', () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const [base, spread] of [[-60, 2], [-35, 5]]) {
    const levels = Array.from({ length: 2400 / L.STEP }, () => base + (random() - 0.5) * spread);
    const shout = (t, seconds, by) => { for (let i = t / L.STEP; i < (t + seconds) / L.STEP; i++) levels[i] += by; };
    shout(600, 4, 15);
    shout(1500, 5, 18);
    shout(900, 0.25, 30); // a ball against the boards
    const found = plain(L.loudMoments(levels, 10));
    assert.equal(found.length, 2, `${base}: ${found}`);
    assert.ok(Math.abs(found[0] - 600) <= 1 && Math.abs(found[1] - 1500) <= 1, `${found}`);
  }
  assert.deepEqual(plain(L.loudMoments(Array(4000).fill(-50), 10)), []);
});
