'use strict';
// When is a job late? Both functions have a copy of this file, because each one is deployed
// from its own folder. A test checks that the copies are the same.
//
// Only elapsed time counts, in milliseconds since 1970. No time zone and no clock change can
// move a deadline.
const MINUTE = 60_000;

// A new, resumed or changed job gets a full period before it can be late.
const countedFrom = (job) => Math.max(job.lastPingAt, job.startAt);
const dueAt = (job) => countedFrom(job) + job.everyMinutes * MINUTE;
const lateAt = (job) => dueAt(job) + job.graceMinutes * MINUTE;

function stateOf(job, now) {
  if (!job.enabled) return 'paused';
  if (now > lateAt(job)) return 'late';
  if (now > dueAt(job)) return 'due';
  return job.lastPingAt ? 'ok' : 'waiting';
}

module.exports = { MINUTE, countedFrom, dueAt, lateAt, stateOf };
