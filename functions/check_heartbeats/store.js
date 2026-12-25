'use strict';
// The only file in this function that uses the Catalyst SDK.
const { Datastore } = require('@zcatalyst/datastore');
const { Mail } = require('@zcatalyst/mail');

const CALL_TIMEOUT_MS = 30_000;
const OUTAGE_COLUMNS = 'ROWID, outage_key, job_id, job_name, counted_from, last_ping_at, late_at, ended_at';

// The SDK rejects with a plain object when Catalyst answers with an error. Some SDK errors carry
// the request headers with the access token, so only the status, code and message are ever logged.
function describe(error) {
  return [error?.statusCode, error?.code, error?.message].filter(Boolean).join(' ') || 'unknown error';
}

// SDK calls have no timeout of their own.
async function call(name, promise) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('no answer in time')), CALL_TIMEOUT_MS);
  });
  try {
    return await Promise.race([promise, timeout]);
  } catch (error) {
    throw Object.assign(new Error(`${name}: ${describe(error)}`), { code: error?.code });
  } finally {
    clearTimeout(timer);
  }
}

// Only whole numbers go into ZCQL here. Names are sent as JSON rows.
function int(value) {
  if (!/^\d{1,19}$/.test(String(value))) throw new Error('expected a whole number');
  return String(value);
}

function createStore(app) {
  // Always pass the app to the service class, so calls run with the scope you chose.
  const datastore = new Datastore(app);
  const mail = new Mail(app);

  async function query(name, zcql) {
    const rows = await call(name, datastore.executeZCQLQuery(zcql));
    return (rows || []).map((row) => Object.values(row)[0]);
  }

  // true: the row is new. false: a row with this unique value was there.
  async function insertOnce(name, table, row) {
    try {
      await call(name, datastore.table(table).insertRow(row));
      return true;
    } catch (error) {
      if (error.code !== 'DUPLICATE_VALUE') throw error;
      return false;
    }
  }

  // A SELECT returns at most 300 rows and does not say when there are more. The rest waits for the next run.
  const outages = async (where) =>
    (await query('read outages', `SELECT ${OUTAGE_COLUMNS} FROM HeartbeatOutages WHERE ${where} ORDER BY late_at ASC LIMIT 300`))
      .map((row) => ({
        id: String(row.ROWID),
        key: row.outage_key,
        jobId: String(row.job_id),
        jobName: String(row.job_name),
        countedFrom: Number(row.counted_from),
        lastPingAt: Number(row.last_ping_at),
        lateAt: Number(row.late_at),
        endedAt: Number(row.ended_at),
      }));

  return {
    // Returns our lock row, or null when another run has the lease.
    // Only the insert decides: lock_name is unique, so one row can exist.
    async claimRun(owner, now, leaseMs) {
      const read = async () => (await query('read lock',
        "SELECT ROWID, run_owner, locked_until, finished_at FROM HeartbeatLock WHERE lock_name = 'check' LIMIT 1"))[0];
      const old = await read();
      if (old && Number(old.locked_until) >= now) return null;
      // This deletes the expired row that we read, never a newer one: a new row has another
      // ROWID. It is no problem if another run deleted it first.
      if (old) await query('remove old lock', `DELETE FROM HeartbeatLock WHERE ROWID = ${int(old.ROWID)}`);
      const finishedAt = Number(old?.finished_at) || 0;
      await insertOnce('create lock', 'HeartbeatLock', {
        lock_name: 'check', run_owner: owner, locked_until: now + leaseMs, finished_at: finishedAt,
      });
      // The SDK can send an insert twice after a connection error, and then our own row is the
      // duplicate. So look at who owns the row.
      const row = await read();
      return row?.run_owner === owner ? { id: String(row.ROWID), finishedAt } : null;
    },

    // The row stays until freeAt, so a duplicate run right after this one is skipped.
    releaseRun: (id, freeAt, finishedAt) => query('release run',
      `UPDATE HeartbeatLock SET locked_until = ${int(freeAt)}, finished_at = ${int(finishedAt)} WHERE ROWID = ${int(id)}`),

    async listJobs(limit) {
      const rows = await query('read jobs',
        `SELECT ROWID, job_name, every_minutes, grace_minutes, enabled, start_at, last_ping_at FROM HeartbeatJobs LIMIT ${int(limit)}`);
      return rows.map((row) => ({
        id: String(row.ROWID),
        name: String(row.job_name),
        everyMinutes: Number(row.every_minutes),
        graceMinutes: Number(row.grace_minutes),
        enabled: row.enabled === true || row.enabled === 'true',
        startAt: Number(row.start_at) || 0,
        lastPingAt: Number(row.last_ping_at) || 0,
      }));
    },

    openOutages: () => outages('ended_at = 0'),
    unsentMissed: () => outages('alert_sent_at = 0 AND ended_at = 0'),
    unsentRecovered: (since) => outages(`recovery_sent_at = 0 AND ended_at > ${int(since)}`),

    // outage_key is unique. If the row is already there, this silence is known.
    openOutage: ({ key, job, countedFrom, lateAt, now }) => insertOnce('open outage', 'HeartbeatOutages', {
      outage_key: key,
      job_id: job.id,
      job_name: job.name,
      counted_from: countedFrom,
      last_ping_at: job.lastPingAt,
      late_at: lateAt,
      opened_at: now,
      ended_at: 0,
      alert_sent_at: 0,
      recovery_sent_at: 0,
    }),

    // quietAt: mark both messages as done, so none is sent.
    endOutage: (id, endedAt, quietAt) => query('end outage',
      `UPDATE HeartbeatOutages SET ended_at = ${int(endedAt)}` +
      `${quietAt === null ? '' : `, alert_sent_at = ${int(quietAt)}, recovery_sent_at = ${int(quietAt)}`} WHERE ROWID = ${int(id)}`),

    sendEmail: ({ from, to, subject, content }) => call('send email', mail.sendMail({
      from_email: from, to_email: to, subject, content, html_mode: false,
    })),

    // One by one, by ROWID.
    async markSent(missed, recovered, now) {
      for (const { id } of missed) {
        await query('mark email', `UPDATE HeartbeatOutages SET alert_sent_at = ${int(now)} WHERE ROWID = ${int(id)}`);
      }
      for (const { id } of recovered) {
        await query('mark email', `UPDATE HeartbeatOutages SET alert_sent_at = ${int(now)}, recovery_sent_at = ${int(now)} WHERE ROWID = ${int(id)}`);
      }
    },
  };
}

module.exports = { createStore, describe };
