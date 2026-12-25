'use strict';
// These tests run the job with the real SDK packages against a local fake.
const test = require('node:test');
const assert = require('node:assert/strict');
const { zcAuth } = require('../functions/check_heartbeats/node_modules/@zcatalyst/auth');
const { runCheck, LEASE_MS, MAX_JOBS } = require('../functions/check_heartbeats/checker');
const { createStore, describe } = require('../functions/check_heartbeats/store');
const { readConfig } = require('../functions/check_heartbeats/config');
const { buildEmail } = require('../functions/check_heartbeats/email');
const { startFakeCatalyst, HEADERS } = require('./fake-catalyst');

const MINUTE = 60_000;
const DAY = 86_400_000;
const ENV = { ALERT_FROM: 'alerts@example.com', ALERT_TO: 'a@example.com, b@example.com' };
const isMail = (request) => request.path === '/email/send';

async function setUp(t, env = ENV) {
  const fake = await startFakeCatalyst();
  t.after(fake.stop);
  const app = await zcAuth.init({ catalystHeaders: HEADERS }, { scope: 'admin' });
  const world = { fake, time: Date.UTC(2026, 0, 10), store: createStore(app) };
  let id = 100;
  // Every 60 minutes with 10 minutes of grace, last call just now.
  world.job = (name, more = {}) => {
    const row = {
      ROWID: String(++id), job_name: name, ping_hash: String(id), every_minutes: 60, grace_minutes: 10,
      enabled: true, start_at: world.time - DAY, last_ping_at: world.time, ...more,
    };
    fake.tables.HeartbeatJobs.push(row);
    return row;
  };
  world.run = () => runCheck({ store: world.store, config: readConfig(env), now: () => world.time });
  // Runs the check every 5 minutes.
  world.pass = async (minutes) => {
    for (let i = 0; i < minutes / 5; i++) {
      world.time += 5 * MINUTE;
      assert.deepEqual((await world.run()).errors, []);
    }
  };
  world.subjects = () => fake.emails.map((email) => email.subject);
  return world;
}

test('one alert for a missed call, one message when the job runs again', async (t) => {
  const world = await setUp(t);
  const backup = world.job('backup');
  world.job('report', { every_minutes: 1440 });

  await world.pass(70); // 60 minutes and 10 of grace
  assert.deepEqual(world.subjects(), []);
  await world.pass(5);
  assert.deepEqual(world.subjects(), ['No call from: backup']);
  const [mail] = world.fake.emails;
  assert.equal(mail.from_email, 'alerts@example.com');
  assert.equal(mail.to_email, 'a@example.com,b@example.com');
  assert.equal(mail.html_mode, 'false');
  assert.match(mail.content, /Last call: 2026-01-10 00:00 UTC/);
  assert.match(mail.content, /Expected at the latest: 2026-01-10 01:10 UTC/);

  await world.pass(300); // still silent: nothing new
  assert.equal(world.fake.emails.length, 1);
  assert.equal(world.fake.tables.HeartbeatOutages.length, 1);

  backup.last_ping_at = world.time + MINUTE;
  await world.pass(5);
  assert.deepEqual(world.subjects().slice(1), ['Running again: backup']);
  assert.match(world.fake.emails[1].content, /\(306 min\)/);
  await world.pass(60);
  assert.equal(world.fake.emails.length, 2);

  await world.pass(30); // the next silence is a new outage
  assert.deepEqual(world.subjects().slice(2), ['No call from: backup']);
  assert.equal(world.fake.tables.HeartbeatOutages.length, 2);
  assert.ok(world.fake.requests.every((request) => request.auth === 'Zoho-oauthtoken fake-admin-token'));
});

test('a call within the grace time never alerts', async (t) => {
  const world = await setUp(t);
  const backup = world.job('backup');
  for (let i = 0; i < 5; i++) {
    await world.pass(70);
    backup.last_ping_at = world.time;
  }
  assert.equal(world.fake.emails.length, 0);
  assert.equal(world.fake.tables.HeartbeatOutages.length, 0);
});

test('a job that never called is reported', async (t) => {
  const world = await setUp(t);
  world.job('new', { start_at: world.time, last_ping_at: 0 });
  await world.pass(70);
  assert.equal(world.fake.emails.length, 0);
  await world.pass(5);
  assert.match(world.fake.emails[0].content, /Last call: never/);
});

test('several jobs that fail together are in one email', async (t) => {
  const world = await setUp(t);
  world.job('a');
  world.job('b');
  await world.pass(75);
  assert.deepEqual(world.subjects(), ['No call from: a, b']);
});

test('of 20 runs at the same time only one does the work', async (t) => {
  const world = await setUp(t);
  world.job('backup');
  for (let round = 1; round <= 3; round++) { // from round 2 on, an expired lock row is in the way
    world.time += 75 * MINUTE;
    const all = await Promise.all(Array.from({ length: 20 }, () => world.run()));
    assert.equal(all.filter((summary) => summary.skipped).length, 19);
    assert.equal(world.fake.tables.HeartbeatLock.length, 1);
    assert.equal(world.fake.emails.length, 1);
    assert.equal(world.fake.tables.HeartbeatOutages.length, 1);
  }
});

test('even without the lease, one silence is stored once', async (t) => {
  const { store, fake, time } = await setUp(t);
  const outage = { key: '1-5', job: { id: '1', name: 'x', lastPingAt: 5 }, countedFrom: 5, lateAt: 6, now: time };
  const results = await Promise.all(Array.from({ length: 20 }, () => store.openOutage(outage)));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(fake.tables.HeartbeatOutages.length, 1);
});

test('a run that read an expired lock late cannot remove the new one', async (t) => {
  const { store, fake, time } = await setUp(t);
  await store.claimRun('1'.repeat(36), time, 1000);
  const later = time + 2000;
  let second;
  fake.intercept = async ({ body }) => {
    if (!body.includes('DELETE') || second) return;
    second = store.claimRun('2'.repeat(36), later, 1000); // overtakes while the third run waits
    await second;
  };
  const third = await store.claimRun('3'.repeat(36), later, 1000);
  assert.ok(await second);
  assert.equal(third, null);
  assert.equal(fake.tables.HeartbeatLock[0].run_owner, '2'.repeat(36));
});

test('a duplicate start is skipped, and a crashed run blocks only until its lease ends', async (t) => {
  const world = await setUp(t);
  await world.pass(5);
  world.time += 5_000;
  assert.equal((await world.run()).skipped, true);
  world.time += MINUTE;
  assert.ok(await world.store.claimRun('0'.repeat(36), world.time, LEASE_MS)); // and then it crashes
  world.time += LEASE_MS;
  assert.equal((await world.run()).skipped, true);
  world.time += 1;
  assert.equal((await world.run()).skipped, undefined);
});

test('the lease is ours when the insert was sent twice', async (t) => {
  const { store, fake, time } = await setUp(t);
  let dropped = false;
  const isInsert = ({ path }) => path === '/table/HeartbeatLock/row';
  fake.intercept = (request) => (isInsert(request) && !dropped ? (dropped = true, 'lose-answer') : undefined);
  assert.ok(await store.claimRun('1'.repeat(36), time, 1000));
  assert.equal(fake.requests.filter(isInsert).length, 2);
  assert.equal(fake.tables.HeartbeatLock.length, 1);
});

test('a failed email is sent by the next run', async (t) => {
  const world = await setUp(t);
  world.job('backup');
  await world.pass(70);
  world.fake.intercept = (request) => (isMail(request) ? 'broken' : undefined);
  world.time += 5 * MINUTE;
  assert.match((await world.run()).errors[0], /^send email: 500/);
  assert.equal(world.fake.tables.HeartbeatOutages.length, 1);
  world.fake.intercept = () => {};
  await world.pass(10);
  assert.deepEqual(world.subjects(), ['No call from: backup']);
});

test('when the job is back before the alert could be sent, one message says so', async (t) => {
  const world = await setUp(t);
  const backup = world.job('backup');
  await world.pass(70);
  world.fake.intercept = (request) => (isMail(request) ? 'broken' : undefined);
  world.time += 5 * MINUTE;
  await world.run();
  backup.last_ping_at = world.time;
  world.fake.intercept = () => {};
  await world.pass(10);
  assert.deepEqual(world.subjects(), ['Running again: backup']);
});

test('pausing, changing or deleting a late job ends the outage without a message', async (t) => {
  const world = await setUp(t);
  const paused = world.job('paused');
  const changed = world.job('changed');
  world.job('deleted');
  await world.pass(75);
  assert.equal(world.fake.emails.length, 1);
  paused.enabled = false;
  Object.assign(changed, { every_minutes: 1440, start_at: world.time });
  world.fake.tables.HeartbeatJobs.pop();
  await world.pass(200);
  assert.ok(world.fake.tables.HeartbeatOutages.every((outage) => outage.ended_at > 0));
  assert.equal(world.fake.tables.HeartbeatOutages.length, 3);
  assert.equal(world.fake.emails.length, 1);
});

test('missing addresses are reported on every run, before the first alert is due', async (t) => {
  const world = await setUp(t, {});
  world.job('backup');
  assert.deepEqual((await world.run()).errors, ['ALERT_FROM and ALERT_TO are not set']);
});

test('the time of the last good run moves only when a run had no error', async (t) => {
  const world = await setUp(t);
  const finished = () => world.fake.tables.HeartbeatLock[0].finished_at;
  await world.pass(5);
  const good = world.time;
  assert.equal(finished(), good);
  world.fake.intercept = ({ body }) => (body.includes('FROM HeartbeatJobs') ? 'broken' : undefined);
  world.time += 5 * MINUTE;
  assert.match((await world.run()).errors[0], /read jobs/);
  assert.equal(finished(), good);
  assert.equal(world.fake.tables.HeartbeatLock[0].locked_until, world.time + 45_000); // released all the same
  world.fake.intercept = () => {};
  await world.pass(5);
  assert.equal(finished(), world.time);
});

test('a full table is reported and ends no outage by mistake', async (t) => {
  const world = await setUp(t);
  for (let i = 0; i < MAX_JOBS; i++) world.job(`job ${i}`, { last_ping_at: world.time + DAY });
  world.job('one too many');
  await world.store.openOutage({
    key: 'x', job: { id: world.fake.tables.HeartbeatJobs.at(-1).ROWID, name: 'one too many', lastPingAt: 1 }, countedFrom: 1, lateAt: 2, now: world.time,
  });
  assert.match((await world.run()).errors[0], /more than 300 jobs/);
  assert.equal(world.fake.tables.HeartbeatOutages[0].ended_at, 0);
});

test('a job name cannot add mail headers', () => {
  const outage = { jobName: 'backup\r\nBcc: x@example.com', lastPingAt: 0, lateAt: 0, endedAt: 0 };
  assert.equal(buildEmail([outage], []).subject, 'No call from: backup Bcc: x@example.com');
  assert.ok(buildEmail(Array(50).fill(outage), []).subject.length <= 150);
});

test('logged errors leave out the credentials that SDK errors carry', async () => {
  const headers = { 'x-zc-admin-cred-token': 'secret-token' };
  const error = await zcAuth.init({ catalystHeaders: headers }, { scope: 'admin' }).catch((e) => e);
  assert.match(JSON.stringify(error), /secret-token/); // this is why describe() exists
  assert.doesNotMatch(describe(error), /secret-token/);
});

test('the job reports success and failure to Catalyst', async (t) => {
  await setUp(t);
  Object.assign(process.env, ENV);
  t.after(() => { for (const name of Object.keys(ENV)) delete process.env[name]; });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const job = require('../functions/check_heartbeats');
  const run = async (catalystHeaders) => {
    const calls = [];
    await job({}, { catalystHeaders, closeWithSuccess: () => calls.push('success'), closeWithFailure: () => calls.push('failure') });
    return calls;
  };
  assert.deepEqual(await run(HEADERS), ['success']);
  assert.deepEqual(await run({}), ['failure']);
});
