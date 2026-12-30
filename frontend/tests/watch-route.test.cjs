const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const ts = require('typescript');

/** Work that goes on after the response, as the host would keep it going. */
let going = [];
/**
 * One running copy of the site: the real routes, the real SDK and the real client of the host's cache, with a memory of
 * its own. Only the AI's server and the cache's server are stand-ins, and every copy uses the same ones.
 */
function copy() {
  const loaded = new Map();
  const load = (file) => {
    if (loaded.has(file)) return loaded.get(file);
    const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    const exports = {};
    loaded.set(file, exports);
    // Its pauses are 20 times shorter here; the clock is not touched.
    const soon = (f, ms) => setTimeout(f, file.endsWith('once.ts') ? ms / 20 : ms);
    new Function('exports', 'require', 'setTimeout', code)(exports, (name) =>
      name.startsWith('@/') ? load(`${name.slice(2)}.ts`)
        : name.startsWith('./') ? load(path.join(path.dirname(file), `${name}.ts`))
          : name === 'next/server' ? { after: (work) => going.push(work) } : require(name), soon);
    return exports;
  };
  return load;
}
let site;
let route;
const CODE = 'fixture-access';
let server;
let asked = [];
let reply;
const answer = (value, stop = 'end_turn') => ({ status: 200, body: {
  id: 'msg_1', type: 'message', role: 'assistant', model: 'fixture', stop_reason: stop, stop_sequence: null,
  content: value === null ? [] : [{ type: 'text', text: JSON.stringify(value) }], usage: { input_tokens: 1, output_tokens: 1 },
} });
const GOAL = { what: 'goal', t: 12, team: 'A', sure: true };
const quiet = { info: console.info, error: console.error, warn: console.warn };

/** The host's cache as its client in `@vercel/functions` sees it. `down`: whether it answers nothing useful this time, which that client keeps quiet about. */
const cache = { kept: new Map(), down: () => false };
const cacheServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d)).on('end', () => {
    if (cache.down(req.method, req.url, body)) return res.writeHead(500).end();
    if (req.method === 'POST') {
      cache.kept.set(req.url, { body, until: Date.now() + Number(req.headers['x-vercel-revalidate']) * 1000 });
      return res.writeHead(200).end();
    }
    const kept = cache.kept.get(req.url);
    if (!kept) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/json', 'x-vercel-cache-state': kept.until > Date.now() ? 'fresh' : 'expired' }).end(kept.body);
  });
});
/** Lets go of the AI's answer when the test says so. */
let held = null;

before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => {
      asked.push(JSON.parse(body));
      const said = typeof reply === 'function' ? reply(asked.at(-1)) : reply;
      const send = () => res.writeHead(said.status, { 'content-type': 'application/json', ...said.headers }).end(JSON.stringify(said.body));
      if (held) held.push(send); else send();
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  await new Promise((done) => cacheServer.listen(0, '127.0.0.1', done));
  process.env.RUNTIME_CACHE_ENDPOINT = `http://127.0.0.1:${cacheServer.address().port}/`;
  process.env.RUNTIME_CACHE_HEADERS = '{}';
  console.info = console.error = console.warn = () => {};
});
after(() => { Object.assign(console, quiet); server.close(); cacheServer.close(); });
beforeEach(async () => {
  await Promise.all(going.splice(0));
  cache.kept.clear();
  cache.down = () => false;
  held = null;
  site = copy();
  route = site('app/api/watch/route.ts');
  process.env.ANTHROPIC_API_KEY = 'fixture-key';
  process.env.VISION_ACCESS_CODE = CODE;
  asked = [];
  reply = answer(GOAL);
});

/** As much of a JPEG as the site looks at: how it begins, and how large the picture is. */
const jpeg = (size = 40, [w, h] = [672, 378], before = []) => {
  const b = Buffer.alloc(size);
  b.set([0xff, 0xd8, ...before, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0, 0xff, 0xda, 0, 2]);
  return new Blob([b], { type: 'image/jpeg' });
};
/** Asks whether the AI is on, or for an answer by its name. */
async function get(name, { at = route, access = CODE } = {}) {
  const res = await at.GET({ headers: new Headers(access ? { 'x-pitchlens-access': access } : {}), nextUrl: new URL(`https://pitchlens.example/api/watch${name ? `?answer=${name}` : ''}`) });
  return { status: res.status, body: await res.json() };
}
/** What the page calls a question: it must be what the server calls it. */
async function nameOf({ step = 'look', times = [10, 12], pictures = [jpeg(), jpeg()], hint = 'people shouted here' } = {}) {
  const { questionHead } = site('lib/reel/watched.ts');
  const sum = await crypto.subtle.digest('SHA-256', await new Blob([questionHead(step, times, ['red shirts', 'blue shirts'], hint, pictures.map((p) => p.size)), ...pictures]).arrayBuffer());
  return Buffer.from(sum).toString('hex');
}
const until = async (yes) => { while (!yes()) await new Promise((done) => setTimeout(done, 5)); };
async function post({ at = route, address, key, step = 'look', access = CODE, origin = 'https://pitchlens.example', times = [10, 12], pictures = [jpeg(), jpeg()], hint = 'people shouted here' } = {}) {
  const form = new FormData();
  form.set('times', JSON.stringify(times));
  form.set('kits', JSON.stringify(['red shirts', 'blue shirts']));
  form.set('hint', hint);
  for (const p of pictures) form.append('picture', p, 'p.jpg');
  const headers = { host: 'pitchlens.example' };
  if (origin) headers.origin = origin;
  if (access) headers['x-pitchlens-access'] = access;
  const request = new Request(`https://pitchlens.example/api/watch?step=${step}`, { method: 'POST', body: form, headers });
  // Request drops a Host header; the route only ever sees one that Next has kept.
  const kept = new Headers(request.headers); kept.set('host', 'pitchlens.example');
  if (address) kept.set('x-vercel-forwarded-for', address);
  if (key) kept.set('x-pitchlens-key', key);
  const res = await at.POST({ headers: kept, nextUrl: new URL(request.url), signal: request.signal, formData: () => request.formData() });
  return { status: res.status, body: await res.json() };
}

test('stays off until there is both a key to pay with and a code to ask for', async () => {
  assert.equal((await get()).body.available, true);
  for (const name of ['ANTHROPIC_API_KEY', 'VISION_ACCESS_CODE']) {
    const value = process.env[name];
    delete process.env[name];
    // Which setting is missing is said, never a value.
    assert.deepEqual((await get()).body, { available: false, needs: name });
    assert.equal((await post()).status, 503);
    process.env[name] = value;
  }
  assert.equal(asked.length, 0);
});

test('an owner who switched it off is not asked for a setting', async () => {
  process.env.WATCH_CALLS_PER_HOUR = '0';
  assert.deepEqual((await get()).body, { available: false, needs: null });
  delete process.env.WATCH_CALLS_PER_HOUR;
});

test('nobody without the code, and no other site, can spend money here', async () => {
  assert.deepEqual([(await post({ access: null })).status, (await post({ access: 'wrong' })).status], [401, 401]);
  assert.deepEqual([(await post({ origin: 'https://evil.example' })).status, (await post({ origin: null })).status], [403, 403]);
  assert.equal(asked.length, 0);
});

test('guessing the code is slow, and does not lock out anybody else', async () => {
  const address = '203.0.113.9';
  for (let i = 0; i < 20; i++) assert.equal((await post({ access: `guess ${i}`, address })).status, 401);
  // The page keeps its code: nothing was said about it.
  assert.deepEqual(await post({ address }).then((r) => [r.status, r.body.code]), [429, 'full']);
  assert.equal(asked.length, 0);
  assert.equal((await post({ address: '203.0.113.10' })).status, 200);
});

test("the owner's own tools can send the code by the other name, and guessing is no quicker that way", async () => {
  const address = '203.0.113.12';
  // The page sends whatever was typed; the store of secrets adds the real one.
  assert.equal((await post({ access: 'typed', key: CODE, address })).status, 200);
  assert.equal((await post({ access: null, key: CODE, address })).status, 200);
  assert.equal((await post({ access: null, key: 'wrong', address })).status, 401);
  for (let i = 0; i < 10; i++) assert.equal((await post({ access: `one ${i}`, key: `other ${i}`, address })).status, 401);
  assert.equal((await post({ key: CODE, address })).status, 429);
});

test('a phone that keeps sending an old code locks nobody out who shares its connection', async () => {
  const address = '203.0.113.11';
  for (let i = 0; i < 40; i++) assert.equal((await post({ access: 'last season', address })).body.code, 'access');
  assert.equal((await post({ address })).status, 200);
});

test('refuses what it did not ask for before paying for it', async () => {
  assert.equal((await post({ step: 'anything' })).status, 404);
  assert.equal((await post({ times: [1] })).status, 400);
  assert.equal((await post({ pictures: [new Blob(['<svg/>']), jpeg()] })).status, 400);
  assert.equal((await post({ hint: 'x'.repeat(301) })).status, 400);
  assert.equal((await post({ times: Array(101).fill(1), pictures: Array(101).fill(jpeg()) })).status, 400);
  assert.equal((await post({ pictures: [jpeg(4.5 * 1024 * 1024), jpeg()] })).status, 413);
  // The AI charges by size on screen: sixty large flat pictures weigh little and cost over a dollar.
  assert.equal((await post({ times: Array(60).fill(1), pictures: Array(60).fill(jpeg(40, [1932, 1932])) })).status, 413);
  // The page's own largest question, a square video's, has to pass.
  assert.equal((await post({ step: 'stretch', times: Array(100).fill(1), pictures: Array(100).fill(jpeg(40, [672, 672])) })).status === 413, false);
  asked.length = 0;
  assert.equal((await post({ pictures: [new Blob([Buffer.from([0xff, 0xd8, 0, 0])]), jpeg()] })).status, 413);
  // A small size in front of the real one, plainly or hidden behind a mark that has no length.
  const small = [0xff, 0xc0, 0, 11, 8, 0, 8, 0, 8, 1, 1, 0x11, 0];
  for (const before of [small, [0xff, 0xd0, 0, 0x08], [0xff, 0x01, 0, 0x08]]) assert.equal((await post({ pictures: [jpeg(60, [672, 378], before), jpeg()] })).status, 413);
  assert.equal(asked.length, 0);
});

test('sends each picture after its time, and gives back the checked answer', async () => {
  const { status, body } = await post();
  assert.equal(status, 200);
  assert.deepEqual(body, GOAL);
  const content = asked[0].messages[0].content;
  assert.deepEqual(content.map((c) => c.type), ['text', 'image', 'text', 'image', 'text']);
  assert.deepEqual([content[0].text, content[2].text], ['10.0 s', '12.0 s']);
  assert.match(content[4].text, /Team A wears: red shirts.*people shouted here/s);
});

test('says plainly whether trying again can help', async () => {
  const error = (status, type, message = 'x', details) => ({ status, body: { type: 'error', error: { type, message, details } } });
  let n = 0;
  const codes = async (r) => { reply = r; const a = await post({ hint: `question ${++n}` }); return [a.status, a.body.code]; };
  assert.deepEqual(await codes(error(401, 'authentication_error')), [503, 'off']);
  assert.deepEqual(await codes(error(402, 'billing_error')), [503, 'off']);
  assert.deepEqual(await codes(error(404, 'not_found_error')), [503, 'off']);
  assert.deepEqual(await codes(error(400, 'invalid_request_error', 'Your credit balance is too low')), [503, 'off']);
  // The owner's own limit is spent: no use in asking again this month.
  assert.deepEqual(await codes(error(429, 'rate_limit_error', 'x', { error_code: 'enforced_spend_limit_reached' })), [503, 'off']);
  assert.deepEqual(await codes(error(400, 'invalid_request_error', 'You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.')), [503, 'off']);
  // One unreadable picture must not end the whole match.
  assert.deepEqual(await codes(error(400, 'invalid_request_error', 'Could not process image')), [422, 'unusable']);
  assert.deepEqual(await codes(error(429, 'rate_limit_error')), [429, 'retry']);
  assert.deepEqual(await codes(error(529, 'overloaded_error')), [429, 'retry']);
  assert.deepEqual(await codes(error(500, 'api_error')), [502, 'retry']);
  // One question that is too long says nothing about the others, and a machine on the way says nothing about the account.
  assert.deepEqual(await codes(error(400, 'invalid_request_error', 'prompt is too long: 1000500 tokens > 1000000 maximum')), [422, 'unusable']);
  assert.deepEqual(await codes({ status: 403, body: '<html>blocked</html>' }), [502, 'retry']);
  assert.deepEqual(await codes(answer(null, 'refusal')), [502, 'unusable']);
  assert.deepEqual(await codes(answer({ what: 'party' })), [502, 'unusable']);
});

test('stops at the hourly limit, before paying', async () => {
  process.env.WATCH_CALLS_PER_HOUR = '1';
  try {
    // Only what was paid for counts, and an answer that is already there is given out as ever.
    reply = { status: 529, body: { type: 'error', error: { type: 'overloaded_error', message: 'x' } } };
    assert.equal((await post()).body.code, 'retry');
    reply = answer(GOAL);
    assert.equal((await post()).status, 200);
    const { status, body } = await post({ hint: 'another question' });
    assert.deepEqual([status, body.code], [429, 'full']);
    assert.equal((await post()).status, 200);
    assert.equal(asked.length, 2);
    process.env.WATCH_CALLS_PER_HOUR = '0';
    assert.equal((await get()).body.available, false);
    assert.equal((await post()).body.code, 'off');
  } finally {
    delete process.env.WATCH_CALLS_PER_HOUR;
  }
});

test('an answer outlives the phone that asked: the phone fetches it by name, from any copy of the site, for no more money', async () => {
  const other = copy()('app/api/watch/route.ts');
  const name = await nameOf();
  assert.deepEqual(await get(name).then((r) => [r.status, r.body.code]), [404, 'unknown']);
  held = [];
  const gone = post();
  await until(() => held.length);
  // Meanwhile the same question comes again, to this copy and to another one, and somebody asks by name.
  const again = [post(), post({ at: other }), get(name), get(name, { at: other })];
  await new Promise((done) => setTimeout(done, 300));
  held.forEach((send) => send());
  for (const { status, body } of await Promise.all([gone, ...again])) assert.deepEqual([status, body], [200, GOAL]);
  assert.deepEqual((await get(name, { at: copy()('app/api/watch/route.ts') })).body, GOAL);
  assert.equal(asked.length, 1);
  // Another question is another question.
  held = null;
  await post({ hint: 'something else' });
  assert.equal(asked.length, 2);
});

test('answers are for people with the code only', async () => {
  await post();
  const name = await nameOf();
  assert.deepEqual([(await get(name, { access: null })).status, (await get(name, { access: 'wrong' })).status], [401, 401]);
  assert.equal((await get('../count')).status, 400);
});

test('a copy of the site that dies in the middle of a question does not take it along', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { ASKED_LIKE_THIS } = site('lib/server/ai.ts');
  const name = await nameOf();
  await post();
  await Promise.all(going.splice(0));
  const key = [...cache.kept.keys()].find((k) => k.includes(`${ASKED_LIKE_THIS}-${name}`));
  // Its last sign of life, a while ago.
  cache.kept.set(key, { body: JSON.stringify({ at: Date.now() - 60_000 }), until: Infinity });
  const next = copy()('app/api/watch/route.ts');
  assert.deepEqual(await get(name, { at: next }).then((r) => [r.status, r.body.code]), [404, 'unknown']);
  assert.equal((await post({ at: next })).status, 200);
  assert.equal(asked.length, 2);
});

/** The question's place in the shared cache. */
const placeOf = async () => `${site('lib/server/ai.ts').ASKED_LIKE_THIS}-${await nameOf()}`;

test('one look at the shared cache that fails does not buy an answer again', async () => {
  await post();
  await Promise.all(going.splice(0));
  const place = await placeOf();
  // Every other look at it finds nothing, as when it is slow.
  let n = 0;
  cache.down = (method, url) => method === 'GET' && url.includes(place) && n++ % 2 === 0;
  for (let i = 0; i < 3; i++) {
    const at = copy()('app/api/watch/route.ts');
    assert.equal((await get(await nameOf(), { at })).status, 200);
    assert.equal((await post({ at: copy()('app/api/watch/route.ts') })).status, 200);
  }
  assert.equal(asked.length, 1);
});

test('while one copy is at it, looks that fail do not make another one begin', async () => {
  held = [];
  const first = post();
  await until(() => held.length);
  const place = await placeOf();
  let looked = 0;
  cache.down = (method, url) => method === 'GET' && url.includes(place) && looked++ > 1 && looked < 8;
  const second = post({ at: copy()('app/api/watch/route.ts') });
  await until(() => looked > 9);
  held.forEach((send) => send());
  assert.deepEqual((await Promise.all([first, second])).map((a) => a.status), [200, 200]);
  assert.equal(asked.length, 1);
});

test('two copies that begin in the same instant pay once', async () => {
  held = [];
  const both = [post(), post({ at: copy()('app/api/watch/route.ts') })];
  await until(() => held.length);
  await new Promise((done) => setTimeout(done, 200));
  held.forEach((send) => send());
  for (const { body } of await Promise.all(both)) assert.deepEqual(body, GOAL);
  assert.equal(asked.length, 1);
});

test('a first mark that gets lost does not let another copy begin too', async () => {
  let lost = 0;
  cache.down = (method, _url, body) => method === 'POST' && body.includes('"by"') && lost++ === 0;
  held = [];
  const first = post();
  await until(() => held.length);
  const second = post({ at: copy()('app/api/watch/route.ts') });
  const look = get(await nameOf(), { at: copy()('app/api/watch/route.ts') });
  await new Promise((done) => setTimeout(done, 200));
  assert.equal(asked.length, 1);
  held.forEach((send) => send());
  for (const { body } of await Promise.all([first, second, look])) assert.deepEqual(body, GOAL);
});

test('a mark that arrives late does not cover the answer for good', async () => {
  held = [];
  const first = post();
  await until(() => held.length);
  const place = await placeOf();
  const [key, mark] = [...cache.kept].find(([k]) => k.includes(place));
  held.forEach((send) => send());
  await first;
  await until(() => cache.kept.get(key).body.includes('"value"'));
  cache.kept.set(key, mark);
  await Promise.all(going.splice(0));
  assert.deepEqual((await get(await nameOf(), { at: copy()('app/api/watch/route.ts') })).body, GOAL);
  assert.equal(asked.length, 1);
});

test('whoever waits for another copy passes on that it failed, and leaves the next try to a request with time for it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const place = await placeOf();
  const real = cache.kept.get.bind(cache.kept);
  const mark = (done) => ({ at: Date.now(), by: 'another copy', done });
  /** What each look at the question's place finds, one after the other. */
  const finds = async (...entries) => {
    let n = 0;
    cache.kept.get = (k) => {
      if (!k.includes(place) || n >= entries.length) return real(k);
      const entry = entries[n++]();
      return entry && { body: JSON.stringify(entry), until: Infinity };
    };
    try {
      return await post({ at: copy()('app/api/watch/route.ts') }).then((r) => [r.status, r.body.code]);
    } finally {
      delete cache.kept.get;
    }
  };
  // The other copy had only just begun: the first look was too early to see it.
  assert.deepEqual(await finds(() => null, () => mark(), () => mark(), () => mark({ failure: { status: 502, message: 'x', code: 'unusable', until: Date.now() + 60_000, paid: 1 } })), [502, 'unusable']);
  // It is gone, and that took long to find out.
  const last = mark();
  assert.deepEqual(await finds(() => last, () => { t.mock.timers.setTime(Date.now() + 90_000); return last; }), [502, 'retry']);
  assert.equal(asked.length, 0);
});

test('a failure in one copy does not hide what another one found', async () => {
  reply = answer(null, 'refusal');
  assert.equal((await post()).body.code, 'unusable');
  reply = answer(GOAL);
  assert.equal((await post({ at: copy()('app/api/watch/route.ts') })).status, 200);
  await Promise.all(going.splice(0));
  assert.deepEqual((await get(await nameOf())).body, GOAL);
});

test('nothing covers an answer that is there', async () => {
  // Two copies are at the same question, because neither could see the other.
  cache.down = () => true;
  held = [];
  const [one, two] = [post(), post({ at: copy()('app/api/watch/route.ts') })];
  await until(() => held.length === 2);
  cache.down = () => false;
  held[0]();
  await Promise.race([one, two]);
  await until(() => [...cache.kept.values()].some((k) => k.body.includes('"value"')));
  reply = null;
  held[1]();
  await Promise.all([one, two]);
  await Promise.all(going.splice(0));
  assert.deepEqual((await get(await nameOf(), { at: copy()('app/api/watch/route.ts') })).body, GOAL);
});

test('an answer that could not be shared at the first try is shared at the next', async () => {
  let lost = 0;
  cache.down = (method, _url, body) => method === 'POST' && body.includes('"value"') && lost++ < 2;
  await post();
  await Promise.all(going.splice(0));
  assert.equal(lost, 3);
  assert.equal((await post({ at: copy()('app/api/watch/route.ts') })).status, 200);
  assert.equal(asked.length, 1);
});

test('a question the AI cannot answer is paid for four times a day at most, however often it is sent', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  reply = answer(null, 'refusal');
  for (let i = 0; i < 4; i++) {
    for (const at of [route, copy()('app/api/watch/route.ts')]) assert.deepEqual(await post({ at }).then((r) => [r.status, r.body.code]), [502, 'unusable']);
    t.mock.timers.setTime(Date.now() + 600_000);
  }
  assert.equal(asked.length, 4);
  // What cost nothing in between does not wipe that out.
  reply = answer(GOAL);
  assert.equal((await post({ hint: 'another question' })).status, 200);
});

test('without the shared cache everything still works, and one copy still pays once', async () => {
  cache.down = () => true;
  const answers = await Promise.all([post(), post()]);
  assert.deepEqual(answers.map((a) => a.status), [200, 200]);
  assert.deepEqual((await get(await nameOf())).body, GOAL);
  assert.equal(asked.length, 1);
});

test('a question that failed is asked again when the page sends it again, not when it only looks', async () => {
  reply = { status: 529, body: { type: 'error', error: { type: 'overloaded_error', message: 'x' } } };
  assert.equal((await post()).body.code, 'retry');
  const name = await nameOf();
  assert.equal((await get(name)).body.code, 'retry');
  assert.equal((await get(name, { at: copy()('app/api/watch/route.ts') })).body.code, 'retry');
  assert.equal(asked.length, 1);
  reply = answer(GOAL);
  assert.equal((await post()).status, 200);
  assert.deepEqual((await get(name)).body, GOAL);
});

test('a question that failed while the phone was away is not called unknown: that would mean the server loses things', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  reply = { status: 529, body: { type: 'error', error: { type: 'overloaded_error', message: 'x' } } };
  await post();
  t.mock.timers.setTime(Date.now() + 120_000);
  assert.deepEqual(await get(await nameOf()).then((r) => [r.status, r.body.code]), [404, 'again']);
});

test('waiting is cut short, the work is not', async () => {
  const { once, look } = copy()('lib/server/once.ts');
  let done;
  const work = once('slow', () => new Promise((d) => { done = d; }), { keep: 60, keepFailure: () => 60 });
  await until(() => done);
  assert.equal(await look('slow', 20), 'working');
  assert.equal(await copy()('lib/server/once.ts').look('slow', 20), 'working');
  done('it');
  assert.equal(await work, 'it');
  assert.deepEqual(await look('slow', 20), { value: 'it' });
});

test('every question that may cost money leaves its price in the log, and never what the AI said', async () => {
  const lines = [];
  console.info = console.error = (...words) => lines.push(words.join(' '));
  try {
    reply = { ...answer(GOAL, 'max_tokens') };
    reply.body.content[0].text = '{"what":"goal","t":"SECRET';
    await post();
    reply = answer(GOAL, 'refusal');
    await post();
  } finally {
    console.info = console.error = () => {};
  }
  assert.deepEqual(lines.map((l) => JSON.parse(l)).map((l) => [l.watch, l.end, l.pictures, l.in, l.out]), [['look', 'max_tokens', 2, 1, 1], ['look', 'refusal', 2, 1, 1]]);
});

test('tells the person with the code what is wrong with the AI account', async () => {
  const says = async (status, type, message, details) => { reply = { status, body: { type: 'error', error: { type, message, details } } }; return (await post()).body.detail; };
  assert.match(await says(401, 'authentication_error', 'invalid x-api-key'), /key was not accepted.*ANTHROPIC_API_KEY/);
  assert.match(await says(400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.'), /no credit left/);
  assert.match(await says(402, 'billing_error', 'x'), /no credit left/);
  assert.match(await says(400, 'invalid_request_error', 'You have reached your specified workspace API usage limits.'), /spending limit/);
  assert.match(await says(429, 'rate_limit_error', 'x', { error_code: 'enforced_spend_limit_reached' }), /spending limit/);
  // Not about a picture: every other question would be refused as well.
  assert.match(await says(400, 'invalid_request_error', 'This organization has been disabled.'), /log on Vercel/);
  assert.match(await says(400, 'invalid_request_error', 'In order to access this model, your organization or workspace must have data retention enabled.'), /data retention/);
});

test('a key pasted with a line break still works, and a pause the AI asks for is passed on', async () => {
  process.env.ANTHROPIC_API_KEY = ' fixture-key\n';
  assert.equal((await post()).status, 200);
  reply = { status: 429, headers: { 'retry-after': '37' }, body: { type: 'error', error: { type: 'rate_limit_error', message: 'x' } } };
  asked = [];
  assert.equal((await post({ hint: 'later' })).body.wait, 37);
  // The page waits, not the server: a long pause would outlast it and hide the reason.
  assert.equal(asked.length, 1);
});

const KITS = { football: true, a: { kit: 'yellow', colour: 'Yellow' }, b: { kit: 'black', colour: 'Black' } };
/** Answers each kind of question in its own form, told apart by the form it asks for. */
const byStep = (change = {}) => (q) => {
  const props = q.output_config.format.schema.properties;
  const step = props.football ? 'kits' : props.events ? 'stretch' : 'look';
  return change[step] ?? answer({ kits: KITS, stretch: { events: [], ball: [] }, look: GOAL }[step]);
};
const refusal = (status, type, message) => ({ status, body: { type: 'error', error: { type, message } } });
/** A fresh copy of the site's test, which remembers nothing. */
async function tester() {
  const { GET } = copy()('app/api/watch/test/route.ts');
  return async () => (await GET()).json();
}

test('the site can say without a code that its AI answers, and pays for that once', async () => {
  reply = byStep();
  const ask = await tester();
  const [first] = await Promise.all([ask(), ask()]);
  assert.equal(first.works, true);
  assert.deepEqual(first.saw, ['Black', 'Yellow']);
  await ask();
  assert.equal(asked.length, 3);
  assert.doesNotMatch(JSON.stringify(first), /fixture/);
});

test('a refused account is named, without its key, and a busy AI is not called broken', async () => {
  reply = refusal(401, 'authentication_error', 'invalid x-api-key fixture-key');
  let said = await (await tester())();
  assert.equal(said.works, false);
  assert.match(said.detail, /key was not accepted/);
  assert.doesNotMatch(JSON.stringify(said), /fixture-key/);
  cache.kept.clear();
  reply = refusal(529, 'overloaded_error', 'Overloaded');
  said = await (await tester())();
  assert.equal(said.works, null);
});

test('a test that was partly paid for is not repeated every minute', async (t) => {
  reply = byStep({ look: refusal(400, 'invalid_request_error', 'output_config.format.schema: not supported') });
  const ask = await tester();
  assert.equal((await ask()).works, false);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 120_000 });
  assert.match((await ask()).said, /not supported/);
  assert.equal(asked.length, 3);
  // Put right, it does not go on saying so.
  reply = byStep();
  t.mock.timers.setTime(Date.now() + 3_600_000);
  assert.equal((await ask()).works, true);
});

test('credit that runs out later is noticed, although the last test was good', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-01T10:00:00Z') });
  reply = byStep();
  const ask = await tester();
  assert.equal((await ask()).works, true);
  t.mock.timers.setTime(Date.parse('2027-01-01T23:00:00Z'));
  await ask();
  assert.equal(asked.length, 3);
  reply = refusal(400, 'invalid_request_error', 'Your credit balance is too low');
  t.mock.timers.setTime(Date.parse('2027-01-02T10:00:00Z'));
  const said = await ask();
  assert.equal(said.works, false);
  assert.match(said.detail, /no credit left/);
  // A refused account is one free question, not three.
  assert.equal(asked.length, 4);
});

test('when a real question is refused, a test that was good this morning is made again', async () => {
  reply = byStep();
  const ask = await tester();
  assert.equal((await ask()).works, true);
  reply = refusal(400, 'invalid_request_error', 'Your credit balance is too low');
  assert.equal((await post()).body.code, 'off');
  const said = await ask();
  assert.equal(said.works, false);
  assert.match(said.detail, /no credit left/);
});

test('a key pasted with curly quotes is called what it is', async () => {
  process.env.ANTHROPIC_API_KEY = '\u201cfixture-key\u201d';
  const said = await (await tester())();
  assert.equal(said.works, false);
  assert.match(said.detail, /key was not accepted/);
  assert.equal((await post()).body.code, 'off');
  assert.equal(asked.length, 0);
});

test('switched off, the test asks nothing', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  assert.deepEqual(await (await tester())(), { works: false, needs: 'ANTHROPIC_API_KEY' });
  assert.equal(asked.length, 0);
});
