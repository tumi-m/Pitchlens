const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const ts = require('typescript');

/** Like the real one: kept per question, an old entry is served first, and a failure behind it is swallowed. */
const unstable_cache = (work, _name, { revalidate }) => {
  const kept = new Map();
  return async (...about) => {
    const key = JSON.stringify(about);
    const run = async () => { const value = await work(...about); kept.set(key, { value, at: Date.now() }); return value; };
    const old = kept.get(key);
    if (!old) return run();
    if (Date.now() - old.at > revalidate * 1000) void run().catch(() => {});
    return old.value;
  };
};
/** Loads the real route, the real SDK and the real answer shapes; only the AI's own server is a stand-in. */
function load(file) {
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const exports = {};
  new Function('exports', 'require', code)(exports, (name) =>
    name.startsWith('@/') ? load(`${name.slice(2)}.ts`) : name === 'next/server' ? {} : name === 'next/cache' ? { unstable_cache } : require(name));
  return exports;
}
const route = load('app/api/watch/route.ts');
const CODE = 'fixture-access';
let server;
let asked = [];
let reply;
const answer = (value, stop = 'end_turn') => ({ status: 200, body: {
  id: 'msg_1', type: 'message', role: 'assistant', model: 'fixture', stop_reason: stop, stop_sequence: null,
  content: value === null ? [] : [{ type: 'text', text: JSON.stringify(value) }], usage: { input_tokens: 1, output_tokens: 1 },
} });
const GOAL = { what: 'goal', t: 12, team: 'A', sure: true };
const quiet = { info: console.info, error: console.error };

before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => {
      asked.push(JSON.parse(body));
      const said = typeof reply === 'function' ? reply(asked.at(-1)) : reply;
      res.writeHead(said.status, { 'content-type': 'application/json', ...said.headers }).end(JSON.stringify(said.body));
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  console.info = console.error = () => {};
});
after(() => { Object.assign(console, quiet); server.close(); });
beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = 'fixture-key';
  process.env.VISION_ACCESS_CODE = CODE;
  asked = [];
  reply = answer(GOAL);
});

const jpeg = (size = 40) => { const b = Buffer.alloc(size); b[0] = 0xff; b[1] = 0xd8; return new Blob([b], { type: 'image/jpeg' }); };
async function post({ step = 'look', access = CODE, origin = 'https://pitchlens.example', times = [10, 12], pictures = [jpeg(), jpeg()], hint = 'people shouted here' } = {}) {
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
  const res = await route.POST({ headers: kept, nextUrl: new URL(request.url), signal: request.signal, formData: () => request.formData() });
  return { status: res.status, body: await res.json() };
}

test('stays off until there is both a key to pay with and a code to ask for', async () => {
  assert.equal((await route.GET().json()).available, true);
  for (const name of ['ANTHROPIC_API_KEY', 'VISION_ACCESS_CODE']) {
    const value = process.env[name];
    delete process.env[name];
    // Which setting is missing is said, never a value.
    assert.deepEqual(await route.GET().json(), { available: false, needs: name });
    assert.equal((await post()).status, 503);
    process.env[name] = value;
  }
  assert.equal(asked.length, 0);
});

test('an owner who switched it off is not asked for a setting', async () => {
  process.env.WATCH_CALLS_PER_HOUR = '0';
  assert.deepEqual(await route.GET().json(), { available: false, needs: null });
  delete process.env.WATCH_CALLS_PER_HOUR;
});

test('nobody without the code, and no other site, can spend money here', async () => {
  assert.deepEqual([(await post({ access: null })).status, (await post({ access: 'wrong' })).status], [401, 401]);
  assert.deepEqual([(await post({ origin: 'https://evil.example' })).status, (await post({ origin: null })).status], [403, 403]);
  assert.equal(asked.length, 0);
});

test('refuses what it did not ask for before paying for it', async () => {
  assert.equal((await post({ step: 'anything' })).status, 404);
  assert.equal((await post({ times: [1] })).status, 400);
  assert.equal((await post({ pictures: [new Blob(['<svg/>']), jpeg()] })).status, 400);
  assert.equal((await post({ hint: 'x'.repeat(301) })).status, 400);
  assert.equal((await post({ times: Array(61).fill(1), pictures: Array(61).fill(jpeg()) })).status, 400);
  assert.equal((await post({ pictures: [jpeg(4.5 * 1024 * 1024), jpeg()] })).status, 413);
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
  const codes = async (r) => { reply = r; const a = await post(); return [a.status, a.body.code]; };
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
  assert.deepEqual(await codes(answer(null, 'refusal')), [502, 'unusable']);
  assert.deepEqual(await codes(answer({ what: 'party' })), [502, 'unusable']);
});

test('stops at the hourly limit, before paying', async () => {
  process.env.WATCH_CALLS_PER_HOUR = '1';
  try {
    const { status, body } = await post();
    assert.deepEqual([status, body.code], [429, 'full']);
    assert.equal(asked.length, 0);
    process.env.WATCH_CALLS_PER_HOUR = '0';
    assert.equal((await route.GET().json()).available, false);
    assert.equal((await post()).body.code, 'off');
  } finally {
    delete process.env.WATCH_CALLS_PER_HOUR;
  }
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
  assert.equal((await post()).body.wait, 37);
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
  const site = load('app/api/watch/test/route.ts');
  return async () => (await site.GET()).json();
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
