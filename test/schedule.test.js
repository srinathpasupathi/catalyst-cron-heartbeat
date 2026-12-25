'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stateOf } = require('../functions/heartbeat/schedule');

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2026, 0, 10);
const job = (more) => ({ enabled: true, everyMinutes: 60, graceMinutes: 10, startAt: START, lastPingAt: 0, ...more });

test('both functions use the same rules', () => {
  const read = (name) => fs.readFileSync(path.join(__dirname, '../functions', name, 'schedule.js'), 'utf8');
  assert.equal(read('heartbeat'), read('check_heartbeats'));
});

test('a job is due after its period and late after the grace time', () => {
  const pinged = job({ lastPingAt: START + HOUR });
  const at = (minutes) => stateOf(pinged, START + HOUR + minutes * MINUTE);
  assert.equal(at(0), 'ok');
  assert.equal(at(60), 'ok');
  assert.equal(at(60.01), 'due');
  assert.equal(at(70), 'due');
  assert.equal(at(70.01), 'late');
});

test('a new job waits a full period for its first call', () => {
  assert.equal(stateOf(job(), START + HOUR), 'waiting');
  assert.equal(stateOf(job(), START + 71 * MINUTE), 'late');
});

test('a resumed job starts a new period, and a paused one is never late', () => {
  const old = job({ lastPingAt: START, startAt: START + 100 * HOUR });
  assert.equal(stateOf(old, START + 100 * HOUR + MINUTE), 'ok');
  assert.equal(stateOf({ ...old, enabled: false }, START + 1000 * HOUR), 'paused');
});

test('a daily job on local time needs more than an hour of grace when the clocks change', () => {
  // 09:00 in Berlin is 07:00 UTC in summer and 08:00 UTC in winter. The clocks go back on
  // 25 October 2026, so the time between these two runs is 25 hours.
  const before = Date.UTC(2026, 9, 24, 7);
  const after = Date.UTC(2026, 9, 25, 8);
  assert.equal(after - before, 25 * HOUR);
  const daily = (graceMinutes) => job({ everyMinutes: 1440, graceMinutes, lastPingAt: before });
  assert.equal(stateOf(daily(30), after), 'late'); // a false alarm
  assert.equal(stateOf(daily(90), after), 'due');
  // In spring it is 23 hours, which is early and never late.
  assert.equal(stateOf(job({ everyMinutes: 1440, graceMinutes: 0, lastPingAt: Date.UTC(2026, 2, 28, 8) }), Date.UTC(2026, 2, 29, 7)), 'ok');
});
