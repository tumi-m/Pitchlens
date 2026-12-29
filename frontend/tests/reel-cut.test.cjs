const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const mb = require('mediabunny');

/** The real cutter; "original" needs no browser. */
const loaded = {};
function load(name) {
  if (loaded[name]) return loaded[name];
  const source = fs.readFileSync(path.join(__dirname, '../lib/reel', `${name}.ts`), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = (loaded[name] = {});
  new Function('require', 'exports', code)((n) => (n === 'mediabunny' ? mb : load(n.replace('./', ''))), exports);
  return exports;
}
const { cutReel, measureSeconds } = load('cut');
// 40 s, a whole picture every 4 s, Opus sound in 20 ms packets.
const video = () => fs.openAsBlob(path.join(__dirname, 'fixtures/reel.mp4'));
const clip = (from, to) => ({ from, to, moments: [{ id: String(from), kind: 'goal', side: 0, t: from, player: '' }] });
const MATCH = { teams: ['A', 'B'], moments: [] };

async function packets(blob) {
  const input = new mb.Input({ source: new mb.BlobSource(blob), formats: mb.ALL_FORMATS });
  const read = async (track) => {
    const all = [];
    for await (const p of new mb.EncodedPacketSink(track).packets()) all.push(p);
    return all;
  };
  return { video: await read(await input.getPrimaryVideoTrack()), sound: await read(await input.getPrimaryAudioTrack()) };
}

test('the sound is as long as the picture however many cuts there are, with no holes', async () => {
  const clips = Array.from({ length: 9 }, (_, i) => clip(i * 4 + 0.013, i * 4 + 1.337 + i * 0.011));
  const reel = await cutReel(await video(), clips, MATCH, 'original');
  const { sound } = await packets(reel.blob);
  const length = sound.reduce((s, p) => s + p.duration, 0);
  assert.ok(Math.abs(length - reel.seconds) <= 0.021, `${length} s of sound for ${reel.seconds} s`);
  for (let i = 1; i < sound.length; i++)
    assert.ok(Math.abs(sound[i].timestamp - sound[i - 1].timestamp - sound[i - 1].duration) < 0.002, `hole at ${sound[i].timestamp}`);
});

test('a clip whose first whole picture is inside the clip before it carries on from there', async () => {
  // The picture before 18 s is at 16 s: starting at the next one (20 s) would lose two seconds.
  const reel = await cutReel(await video(), [clip(3, 17), clip(18, 32)], MATCH, 'original');
  assert.ok(Math.abs(reel.seconds - 32) < 0.1, String(reel.seconds));
  assert.equal((await packets(reel.blob)).video.length, 32 * 15);
  // Far apart: both clips, each from its own whole picture (0 s and 24 s).
  const apart = await cutReel(await video(), [clip(1, 5), clip(25, 30)], MATCH, 'original');
  assert.ok(Math.abs(apart.seconds - 11) < 0.1, String(apart.seconds));
});

test('cancelling is honoured up to the last step, and a length can be measured', async () => {
  const controller = new AbortController();
  await assert.rejects(cutReel(await video(), [clip(1, 5)], MATCH, 'original', {
    signal: controller.signal,
    onProgress: () => controller.abort(),
  }));
  assert.ok(Math.abs((await measureSeconds(await video())) - 40) < 0.1);
});
