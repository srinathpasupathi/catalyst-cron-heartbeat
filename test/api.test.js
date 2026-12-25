'use strict';
// These tests run the function with the real SDK packages behind a real HTTP server.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { startFakeCatalyst, HEADERS } = require('./fake-catalyst');
const { CSP, STYLE } = require('../functions/heartbeat/page');

const ADMIN = 'admin-key-for-tests';
const STATUS = 'status-key-for-tests';
const HOUR = 3_600_000;
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const isPing = (request) => request.body.includes('SET last_ping_at');

async function setUp(t) {
  const fake = await startFakeCatalyst();
  process.env.ADMIN_KEY_HASH = sha256(ADMIN);
  process.env.STATUS_KEY_HASH = sha256(STATUS);
  const handler = require('../functions/heartbeat');
  const server = http.createServer((req, res) => {
    Object.assign(req.headers, HEADERS);
    return handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fake.stop();
  });
  async function call(method, path, { key, body } = {}) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: key ? { 'x-admin-key': key } : {},
      body: body === undefined || typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, text, body: text.startsWith('{') ? JSON.parse(text) : undefined };
  }
  const admin = (method, path, body) => call(method, path, { key: ADMIN, body });
  const create = async (name = 'backup') => (await admin('POST', '/jobs', { name, every_minutes: 60, grace_minutes: 10 })).body;
  return { fake, call, admin, create, rows: () => fake.tables.HeartbeatJobs };
}

test('create a job, call its address, see it in the list', async (t) => {
  const { call, admin, rows, fake } = await setUp(t);
  const created = await admin('POST', '/jobs', { name: '  Nightly backup ', every_minutes: 1440, grace_minutes: 90 });
  assert.equal(created.status, 201);
  assert.equal(created.body.job.name, 'Nightly backup');
  assert.equal(created.body.job.state, 'waiting');
  assert.match(created.body.ping_path, /^\/ping\/[0-9a-f]{48}$/);

  const before = Date.now();
  const answer = await call('POST', created.body.ping_path);
  assert.deepEqual([answer.status, answer.text], [200, 'OK\n']);
  assert.ok(rows()[0].last_ping_at >= before);

  const list = await admin('GET', '/jobs');
  assert.equal(list.body.jobs.length, 1);
  assert.equal(list.body.jobs[0].state, 'ok');
  assert.equal(list.body.jobs[0].id, rows()[0].ROWID); // not rounded
  assert.equal(Date.parse(list.body.jobs[0].alert_after) - Date.parse(list.body.jobs[0].last_call_at), 1530 * 60_000);
  assert.ok(fake.requests.every((request) => request.auth === 'Zoho-oauthtoken fake-admin-token'));
});

test('the private address is shown once and only its hash is stored', async (t) => {
  const { admin, create, fake } = await setUp(t);
  const { ping_path: address } = await create();
  const token = address.split('/')[2];
  assert.equal(fake.tables.HeartbeatJobs[0].ping_hash, sha256(token));
  assert.ok(!JSON.stringify(fake.tables).includes(token));
  assert.ok(!(await admin('GET', '/jobs')).text.includes(sha256(token)));
});

test('only a POST to a known address counts', async (t) => {
  const { call, create, rows } = await setUp(t);
  const { ping_path: address } = await create();
  for (const method of ['GET', 'PUT', 'HEAD']) assert.equal((await call(method, address)).status, 405);
  for (const wrong of [`/ping/${'a'.repeat(48)}`, `/ping/${address.slice(6).toUpperCase()}`, "/ping/x'%20OR%20'a'='a", '/ping/', `${address}/more`]) {
    assert.equal((await call('POST', wrong)).status, 404, wrong);
  }
  assert.equal(rows()[0].last_ping_at, 0);
  assert.equal((await call('POST', `${address}/`, { body: 'any output of the job' })).status, 200);
});

test('a call changes only its own job', async (t) => {
  const { call, create, rows } = await setUp(t);
  await create('first');
  const { ping_path: address } = await create('second');
  await call('POST', address);
  assert.equal(rows()[0].last_ping_at, 0);
  assert.ok(rows()[1].last_ping_at > 0);
});

test('a call is tried again when Data Store is busy', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { call, create, fake, rows } = await setUp(t);
  const { ping_path: address } = await create();
  let left = 2;
  fake.intercept = (request) => (isPing(request) && left-- > 0 ? 'busy' : undefined);
  assert.equal((await call('POST', address)).status, 200);
  assert.ok(rows()[0].last_ping_at > 0);

  fake.intercept = (request) => (isPing(request) ? 'busy' : undefined);
  const answer = await call('POST', address);
  assert.equal(answer.status, 503); // so that curl --retry tries again
  assert.equal(answer.headers.get('retry-after'), '5');
  assert.equal(fake.requests.filter(isPing).length, 6);
});

test('an error is never answered with OK, and gives no details', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { call, create, fake } = await setUp(t);
  const { ping_path: address } = await create();
  fake.intercept = () => 'broken';
  const answer = await call('POST', address);
  assert.equal(answer.status, 503);
  assert.doesNotMatch(answer.text, /internal detail/);
});

test('the admin routes need the admin key', async (t) => {
  const { call, create, fake } = await setUp(t);
  const { job } = await create();
  const count = fake.requests.length;
  for (const key of [undefined, 'wrong', STATUS, sha256(ADMIN)]) {
    for (const [method, path] of [['GET', '/jobs'], ['POST', '/jobs'], ['POST', `/jobs/${job.id}`], ['DELETE', `/jobs/${job.id}`]]) {
      assert.equal((await call(method, path, { key })).status, 401);
    }
  }
  assert.equal(fake.requests.length, count);
});

test('missing, malformed or equal key hashes close the admin routes and the page', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { call, admin } = await setUp(t);
  for (const hash of ['', 'replace-with-sha256-of-the-status-key', process.env.ADMIN_KEY_HASH]) {
    process.env.STATUS_KEY_HASH = hash;
    assert.equal((await admin('GET', '/jobs')).status, 503);
    assert.equal((await call('GET', `/status/${STATUS}`)).status, 503);
  }
});

test('bad input is refused and nothing is stored', async (t) => {
  const { admin, create, fake, rows } = await setUp(t);
  const good = { name: 'x', every_minutes: 60, grace_minutes: 10 };
  for (const body of [
    '', '[]', 'null', { ...good, name: '' }, { ...good, name: ' ' }, { ...good, name: 'x'.repeat(101) }, { ...good, name: 'a\nb' }, { ...good, name: 5 },
    { ...good, every_minutes: 0 }, { ...good, every_minutes: 1.5 }, { ...good, every_minutes: '60' }, { ...good, every_minutes: 57_601 },
    { ...good, grace_minutes: -1 }, { name: 'x', every_minutes: 60 }, { ...good, cron: '0 3 * * *' },
  ]) assert.equal((await admin('POST', '/jobs', body)).status, 400, JSON.stringify(body));
  assert.equal((await admin('POST', '/jobs', { ...good, name: 'x'.repeat(20_000) })).status, 413);
  assert.equal(fake.requests.length, 0);
  const { job } = await create();
  for (const body of [{}, { enabled: 'false' }, { every_minutes: null }, { name: 'new' }]) {
    assert.equal((await admin('POST', `/jobs/${job.id}`, body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await admin('POST', '/jobs/abc', { enabled: true })).status, 404);
  assert.equal((await admin('POST', '/jobs/1', { enabled: true })).status, 404);
  assert.equal(rows()[0].enabled, true);
});

test('a name is used once, also by 20 requests at the same time', async (t) => {
  const { admin, rows } = await setUp(t);
  const answers = await Promise.all(Array.from({ length: 20 }, () => admin('POST', '/jobs', { name: 'same', every_minutes: 60, grace_minutes: 10 })));
  assert.equal(answers.filter((a) => a.status === 201).length, 1);
  assert.equal(answers.filter((a) => a.status === 409).length, 19);
  assert.equal(rows().length, 1);
});

test('a job is created once when the answer to the insert is lost', async (t) => {
  const { call, admin, fake, rows } = await setUp(t);
  let dropped = false;
  fake.intercept = ({ path }) => (path.endsWith('/row') && !dropped ? (dropped = true, 'lose-answer') : undefined);
  const created = await admin('POST', '/jobs', { name: 'backup', every_minutes: 60, grace_minutes: 10 });
  assert.equal(created.status, 201);
  assert.equal(rows().length, 1);
  assert.equal((await call('POST', created.body.ping_path)).status, 200);
});

test('no more than 200 jobs', async (t) => {
  const { admin, create, fake } = await setUp(t);
  await create();
  const [row] = fake.tables.HeartbeatJobs;
  for (let i = 1; i < 200; i++) fake.tables.HeartbeatJobs.push({ ...row, ROWID: String(i), job_name: `job ${i}`, ping_hash: String(i) });
  assert.equal((await admin('POST', '/jobs', { name: 'one more', every_minutes: 60, grace_minutes: 10 })).status, 409);
});

test('pause, change, resume and delete', async (t) => {
  const { call, admin, create, rows } = await setUp(t);
  const { job, ping_path: address } = await create();
  Object.assign(rows()[0], { start_at: Date.now() - 9 * HOUR, last_ping_at: Date.now() - 9 * HOUR });
  const change = async (body) => (await admin('POST', `/jobs/${job.id}`, body)).body.job;
  assert.equal((await admin('GET', '/jobs')).body.jobs[0].state, 'late');
  const paused = await change({ enabled: false });
  assert.equal(paused.state, 'paused');
  assert.equal(paused.alert_after, null);
  assert.equal((await call('POST', address)).status, 200); // still answers, so the job itself does not fail
  rows()[0].last_ping_at = Date.now() - 9 * HOUR;
  const resumed = await change({ enabled: true, every_minutes: 30 });
  assert.equal(resumed.state, 'ok'); // a new period, not late at once
  assert.deepEqual([resumed.every_minutes, resumed.grace_minutes], [30, 10]);
  assert.equal((await admin('DELETE', `/jobs/${job.id}`)).status, 200);
  assert.equal(rows().length, 0);
  assert.equal((await call('POST', address)).status, 404);
});

test('the status page needs its key and shows no address', async (t) => {
  const { call, create, fake } = await setUp(t);
  const { ping_path: address } = await create('<script>alert("x")</script>');
  await create('second');
  assert.equal((await call('GET', '/status/wrong')).status, 404);
  assert.equal((await call('GET', `/status/${ADMIN}`)).status, 404);
  assert.equal((await call('GET', '/status')).status, 404);
  assert.equal((await call('POST', `/status/${STATUS}`)).status, 405);
  const page = await call('GET', `/status/${STATUS}`);
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.text, /<script/i);
  assert.match(page.text, /&#60;script&#62;/);
  assert.ok(!page.text.includes(address) && !page.text.includes(fake.tables.HeartbeatJobs[0].ping_hash));
  assert.equal(page.headers.get('content-security-policy'), CSP);
  assert.ok(page.text.includes(`<style>${STYLE}</style>`)); // the CSP holds the hash of exactly this text
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(page.headers.get('cache-control'), 'no-store');
});

test('the page shows late jobs first, missed calls, and a checker that stopped', async (t) => {
  const { call, create, fake } = await setUp(t);
  const now = Date.now();
  await create('fine');
  await create('broken');
  Object.assign(fake.tables.HeartbeatJobs[1], { start_at: now - 9 * HOUR, last_ping_at: now - 9 * HOUR });
  const outage = (name, openedAt, endedAt) => fake.tables.HeartbeatOutages.push({ job_name: name, late_at: openedAt, opened_at: openedAt, ended_at: endedAt });
  outage('broken', now - HOUR, 0);
  outage('earlier', now - 50 * HOUR, now - 49 * HOUR);
  outage('long ago', now - 15 * 24 * HOUR, now - 14 * 24 * HOUR);
  const page = async () => (await call('GET', `/status/${STATUS}`)).text;

  const first = await page();
  assert.match(first, /<h1>1 of 2 jobs is late<\/h1>/);
  assert.ok(first.indexOf('broken') < first.indexOf('fine'));
  assert.match(first, /earlier/);
  assert.doesNotMatch(first, /long ago/);
  assert.match(first, /Alerts may not be sent\. No check has finished without an error yet/);
  assert.doesNotMatch(first, /Last check/);

  fake.tables.HeartbeatLock.push({ lock_name: 'check', finished_at: now - 5 * 60_000 });
  const working = await page();
  assert.doesNotMatch(working, /Alerts may not be sent/);
  assert.ok(working.includes(`Last check <time datetime="${new Date(now - 5 * 60_000).toISOString()}">`));
  fake.tables.HeartbeatLock[0].finished_at = now - HOUR;
  assert.match(await page(), /Alerts may not be sent/);
  assert.match(await page(), /1 of 2 jobs is late/); // does not need the checker
});

test('logs hold no key and no Catalyst token when the start of the SDK fails', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  await setUp(t);
  const handler = require('../functions/heartbeat');
  await handler({ method: 'GET', url: '/jobs', headers: { 'x-admin-key': ADMIN, 'x-zc-admin-cred-token': 'secret-token' } }, { writeHead: () => {}, end: () => {} });
  const line = log.mock.calls[0].arguments.join(' ');
  assert.doesNotMatch(line, /secret-token/);
  assert.ok(!line.includes(ADMIN));
});
