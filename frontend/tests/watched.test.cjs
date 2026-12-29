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

const all = { most: 40, fill: 40 };
const goal = (t, more = {}) => ({ what: 'goal', t, team: 0, sure: true, off: 0, ...more });
const told = (verdicts, kickOffs = []) => plain(W.momentsFrom(verdicts, kickOffs, id)).map((m) => [m.kind, m.side, m.t]);

test('a kick-off points at a goal nobody saw, and what may be a goal is never left out', () => {
  const events = [seen(300, 'shot'), seen(500, 'goal'), seen(560, 'kick_off', 1), seen(900, 'kick_off'), seen(5, 'kick_off'), seen(700, 'corner')];
  const list = plain(W.candidates(events, [302, 1500], all));
  // 302 is the shot again; the goal explains the kick-off at 560; the one at 5 s starts the match.
  assert.deepEqual(list.map((c) => c.t), [300, 500, 704, 877.5, 1500]);
  assert.match(list[2].note, /corner/);
  assert.equal(list[3].spread, true);
  assert.deepEqual(plain(W.candidates(events, [1500], { most: 0, fill: 0 })).map((c) => c.t), [500, 877.5]);
});

test('one goal explains one kick-off: a second soon after means a second goal', () => {
  const events = [seen(5, 'kick_off'), seen(500, 'goal'), seen(540, 'kick_off'), seen(610, 'kick_off', 1)];
  assert.deepEqual(plain(W.candidates(events, [], all)).filter((c) => c.spread).map((c) => c.t), [587.5]);
});

test('shots come before corners and noise when there is not room for all', () => {
  const events = [seen(100, 'corner'), seen(200, 'shot'), seen(300, 'save'), seen(400, 'shot')];
  assert.deepEqual(plain(W.candidates(events, [500], { most: 3, fill: 2 })).map((c) => c.t), [200, 300, 400]);
});

test('only a goal the AI is sure of reaches the score; a save belongs to the goalkeeper', () => {
  assert.deepEqual(told([
    goal(100, { team: 1 }), { what: 'shot', t: 103, team: 1, sure: true },
    goal(400, { sure: false }), { what: 'save', t: 600, team: 0, sure: true },
    { what: 'nothing', t: 800, team: 0, sure: true },
  ]), [['goal', 1, 100], ['found', 0, 400], ['save', 1, 600]]);
});

test('one goal seen from two looks counts once, at the time seen best', () => {
  assert.deepEqual(told([
    goal(120, { team: 1, off: 20 }), goal(108, { team: 1 }),
    goal(170, { off: 1 }), { what: 'shot', t: 150, team: 0, sure: true, off: 0 },
  ]), [['goal', 1, 108], ['chance', 0, 150], ['goal', 0, 170]]);
});

test('two goals soon after each other are two; without a kick-off in between, a person says so', () => {
  assert.deepEqual(told([goal(100), goal(118)], [112]), [['goal', 0, 100], ['goal', 0, 118]]);
  assert.deepEqual(told([goal(100), goal(118)]), [['goal', 0, 100], ['found', 0, 118]]);
});

test('the walk back after a goal is not another goal, but it can reveal one', () => {
  const walk = (t) => ({ what: 'earlier_goal', t, team: 0, sure: true, off: 0 });
  assert.deepEqual(told([goal(100), walk(140)]), [['goal', 0, 100]]);
  assert.deepEqual(told([walk(500)]), [['found', 0, 500]]);
  // A kick-off since the known goal: this is the celebration of another one.
  assert.deepEqual(told([goal(100), walk(170)], [130]), [['goal', 0, 100], ['found', 0, 170]]);
});

test('what a person tagged is not counted again, though they tap late; other tags never hide a goal', () => {
  const m = (kind, t) => ({ id: id(), kind, side: 0, t, player: '' });
  const left = (mine, found) => plain(W.newMoments(mine, found)).map((x) => [x.kind, x.t]);
  assert.deepEqual(left([m('goal', 112)], [m('goal', 100), m('goal', 200)]), [['goal', 200]]);
  assert.deepEqual(left([m('kept', 104)], [m('goal', 100)]), [['goal', 100]]);
  assert.deepEqual(left([m('chance', 104)], [m('goal', 100)]), [['found', 100]]);
  assert.deepEqual(left([m('goal', 104)], [m('chance', 100), m('save', 101)]), []);
});

test('minutes count from the first kick-off, unless the match was already under way', () => {
  const start = (events, ball = []) => W.matchStart([{ events, ball }], 2400);
  assert.equal(start([seen(42.6, 'kick_off')]), 42);
  assert.equal(start([seen(300, 'goal'), seen(340, 'kick_off')]), 0);
  assert.equal(start([seen(340, 'kick_off')], [{ from: 0, to: 200, team: 0 }]), 0);
  assert.equal(start([seen(1300, 'kick_off')]), 0);
  assert.equal(start([]), 0);
});

test('turning the teams round turns everything', () => {
  const watched = W.summarise([{ events: [seen(10, 'corner')], ball: [{ from: 0, to: 60, team: 0 }] }], 1);
  const turned = plain(W.flip(watched, [{ id: 'a', kind: 'goal', side: 0, t: 1, player: '' }]));
  assert.deepEqual([turned.watched.ball, turned.watched.corners, turned.moments[0].side], [[0, 60], [0, 1], 1]);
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
