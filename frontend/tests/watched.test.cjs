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
const trace = (t) => ({ what: 'earlier_goal', t, team: 0, sure: true, off: 0 });
const told = (verdicts, kickOffs = []) => plain(W.momentsFrom(verdicts, kickOffs, id)).map((m) => [m.kind, m.side, m.t]);
const sought = (verdicts, kickOffs) => plain(W.searches(verdicts, kickOffs)).map((c) => c.t + 22.5);

test('what may be a goal is always looked at; shots come before corners and noise', () => {
  const events = [seen(300, 'shot'), seen(500, 'goal', 1), seen(700, 'corner'), seen(900, 'penalty')];
  // 302 is the shot again.
  const list = plain(W.candidates(events, [302, 1500], all));
  assert.deepEqual(list.map((c) => c.t), [300, 500, 704, 900, 1500]);
  assert.match(list[2].note, /corner/);
  assert.deepEqual([list[1].goal, list[1].team], [true, 1]);
  assert.deepEqual(plain(W.candidates(events, [1500], { most: 0, fill: 0 })).map((c) => c.t), [500, 900]);
  assert.deepEqual(plain(W.candidates(events, [1500], { most: 3, fill: 2 })).map((c) => c.t), [300, 500, 900]);
});

test('too many shots are thinned over the whole match, not cut off at its end', () => {
  const shots = Array.from({ length: 60 }, (_, i) => seen(i * 40, 'shot'));
  const t = plain(W.candidates(shots, [], { most: 30, fill: 10 })).map((c) => c.t);
  assert.equal(t.length, 30);
  assert.ok(t[0] < 100 && t[29] > 2250, `${t[0]} ${t[29]}`);
});

test('a kick-off no known goal explains sends the AI looking for one', () => {
  assert.deepEqual(sought([goal(500)], [5, 560, 900]), [900]);
  // The shot was no goal, so this kick-off still has none.
  assert.deepEqual(sought([{ what: 'shot', t: 520, team: 0, sure: true }], [5, 560]), [560]);
  // One goal explains one kick-off.
  assert.deepEqual(sought([goal(500)], [5, 540, 610]), [610]);
});

test('a celebration sends the AI looking just before it, unless its goal is known', () => {
  assert.deepEqual(sought([trace(530)], [545]), [530]);
  assert.deepEqual(sought([trace(530), goal(500)], [545]), []);
  assert.deepEqual(sought([trace(0)], []), []); // the goal was before the video began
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
  assert.deepEqual(told([goal(100), trace(140)]), [['goal', 0, 100]]);
  assert.deepEqual(told([trace(530), trace(485)]), [['found', 0, 485]]);
  // A kick-off since the known goal: this is the celebration of another one.
  assert.deepEqual(told([goal(100), trace(170)], [130]), [['goal', 0, 100], ['found', 0, 170]]);
  assert.equal(plain(W.momentsFrom([trace(500)], [], id))[0].after, true);
});

const m = (kind, t, more = {}) => ({ id: id(), kind, side: 0, t, player: '', ...more });
const merged = (now, before, found, kickOffs = []) => plain(W.merge(now, before, found, kickOffs)).moments.map((x) => [x.kind, x.t]);

test('what a person tagged is not counted again, though they tap late; other tags never hide a goal', () => {
  assert.deepEqual(merged([m('goal', 112)], [], [m('goal', 100), m('goal', 200)]), [['goal', 112], ['goal', 200]]);
  assert.deepEqual(merged([m('kept', 104)], [], [m('goal', 100)]), [['kept', 104], ['goal', 100]]);
  assert.deepEqual(merged([m('chance', 104)], [], [m('goal', 100)]), [['chance', 104], ['found', 100]]);
  assert.deepEqual(merged([m('goal', 104)], [], [m('chance', 100), m('save', 101)]), [['goal', 104]]);
  // What was only heard has now been looked at. The walk back belongs to the tagged goal.
  assert.deepEqual(merged([m('found', 50), m('goal', 508)], [], [m('found', 525, { after: true })]), [['goal', 508]]);
});

test('watching the rest answers open questions, and never undoes what a person did', () => {
  const open = m('found', 100), right = m('goal', 300), moved = m('goal', 500), gone = m('goal', 700);
  const now = [open, right, { ...moved, kind: 'chance' }];
  const found = [m('goal', 100), m('goal', 300), m('goal', 500), m('goal', 700), m('goal', 900)];
  assert.deepEqual(merged(now, [open, right, moved, gone], found), [['chance', 500], ['goal', 100], ['goal', 300], ['goal', 900]]);
});

test('a goal first known by its celebration moves to where it happened instead of counting twice', () => {
  const asked = m('found', 326, { after: true });
  const answered = { ...asked, kind: 'goal', side: 1 };
  const out = plain(W.merge([answered], [asked], [m('goal', 300)], [372])).moments;
  assert.deepEqual(out.map((x) => [x.kind, x.side, x.t, x.after]), [['goal', 1, 300, undefined]]);
  // A kick-off in between: two goals.
  assert.equal(merged([answered], [asked], [m('goal', 300)], [315]).length, 2);
});

test('the question about a celebration goes away once its goal is found', () => {
  const asked = m('found', 326, { after: true });
  assert.deepEqual(merged([asked], [asked], [m('goal', 300)], [372]), [['goal', 300]]);
});

test('a penalty shoot-out keeps its clips but not its goals', () => {
  const kicks = [2300, 2335, 2370, 2410].map((t) => seen(t, 'penalty'));
  const kinds = (moments, events) => plain(W.outsideShootOut(moments, events)).map((x) => x.kind);
  assert.deepEqual(kinds([m('goal', 900), m('goal', 2301), m('save', 2336), m('found', 2411)], [seen(900, 'penalty'), ...kicks]), ['goal', 'kept', 'kept', 'kept']);
  // Two penalties in a match are only that.
  assert.deepEqual(kinds([m('goal', 900), m('goal', 980)], [seen(900, 'penalty'), seen(980, 'penalty')]), ['goal', 'goal']);
});

test('what was looked at before is not looked at again, and shots beyond the budget still count', () => {
  const shots = [100, 200, 300, 400].map((t) => seen(t, 'shot'));
  const looked = [{ t: 102, note: 'people shouted here' }];
  const fresh = plain(W.candidates(shots, [], { most: 3, fill: 2 }, looked));
  assert.equal(fresh.length, 2);
  assert.ok(!fresh.some((c) => c.t === 100));
  const rest = plain(W.unchecked(shots, [...looked, ...fresh]));
  assert.equal(rest.length, 1);
  assert.deepEqual([rest[0].what, rest[0].sure], ['shot', false]);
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
