'use strict';
// The rules for alerts. No SDK calls.
const { randomUUID } = require('node:crypto');
const { buildEmail } = require('./email');
const { MINUTE, countedFrom, lateAt, stateOf } = require('./schedule');

const DAY = 24 * 60 * MINUTE;
const MAX_JOBS = 300; // what one SELECT can return
// Longer than the 15 minutes a job function can run, so a run that is still going never loses
// its lease. A crashed run blocks others for this long.
const LEASE_MS = 16 * MINUTE;
const MIN_GAP_MS = 45_000; // a second run this close to the last one is a duplicate

/** One scheduled run. */
async function runCheck({ store, config, now = Date.now }) {
  const startedAt = now();
  const lock = await store.claimRun(randomUUID(), startedAt, LEASE_MS);
  if (!lock) return { skipped: true, errors: [] };

  const summary = { jobs: 0, opened: 0, ended: 0, emailed: 0, errors: [] };
  try {
    await updateOutages({ store, now: startedAt, summary });
    await sendAlerts({ store, config, now, summary });
  } catch (error) {
    summary.errors.push(error.message);
  }
  // The status page warns when finished_at gets old. So it only moves when all went well.
  const finishedAt = summary.errors.length ? lock.finishedAt : now();
  try {
    await store.releaseRun(lock.id, startedAt + MIN_GAP_MS, finishedAt);
  } catch (error) {
    summary.errors.push(error.message);
  }
  return summary;
}

async function updateOutages({ store, now, summary }) {
  const jobs = await store.listJobs(MAX_JOBS);
  if (jobs.length === MAX_JOBS) summary.errors.push(`there may be more than ${MAX_JOBS} jobs, the rest is not checked`);
  summary.jobs = jobs.length;
  const byId = new Map(jobs.map((job) => [job.id, job]));

  const open = await store.openOutages();
  const known = new Set(open.map((outage) => outage.key));
  for (const job of jobs) {
    if (stateOf(job, now) !== 'late') continue;
    // The key names the last call before the silence. It stays the same until the next call,
    // and it is unique in the table, so one silence can only be stored once.
    const key = `${job.id}-${countedFrom(job)}`;
    if (known.has(key)) continue;
    if (await store.openOutage({ key, job, countedFrom: countedFrom(job), lateAt: lateAt(job), now })) summary.opened++;
  }

  for (const outage of open) {
    const job = byId.get(outage.jobId);
    if (job?.enabled && countedFrom(job) === outage.countedFrom) continue; // still silent
    const called = job?.enabled && job.lastPingAt > outage.countedFrom;
    if (!called && jobs.length === MAX_JOBS && !job) continue; // maybe only not read
    // Paused, deleted or changed: nothing recovered, so there is no message.
    await store.endOutage(outage.id, called ? job.lastPingAt : now, called ? null : now);
    summary.ended++;
  }
}

async function sendAlerts({ store, config, now, summary }) {
  // Said on every run, not only when the first alert is due. By then it is too late to find out.
  if (!config.from || !config.to.length) throw new Error('ALERT_FROM and ALERT_TO are not set');
  const missed = await store.unsentMissed();
  const recovered = await store.unsentRecovered(now() - DAY); // older news is not worth an email any more
  if (!missed.length && !recovered.length) return;
  await store.sendEmail({ from: config.from, to: config.to, ...buildEmail(missed, recovered) });
  summary.emailed = missed.length + recovered.length;
  // Marked after sending: a crash in between repeats an email, but loses none.
  await store.markSent(missed, recovered, now());
}

module.exports = { runCheck, LEASE_MS, MAX_JOBS };
