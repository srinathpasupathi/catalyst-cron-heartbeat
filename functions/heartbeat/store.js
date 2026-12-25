'use strict';
// The only file in this function that talks to Catalyst.
const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');

const JOB_COLUMNS = 'ROWID, job_name, every_minutes, grace_minutes, enabled, start_at, last_ping_at';
const CALL_TIMEOUT_MS = 8_000;

// SDK calls have no timeout of their own.
async function call(name, promise) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('no answer in time')), CALL_TIMEOUT_MS);
  });
  try {
    return await Promise.race([promise, timeout]);
  } catch (error) {
    // The SDK rejects with a plain object, and some of its errors carry request headers with
    // tokens. Only these fields go on.
    throw Object.assign(new Error(`${name}: ${error?.message || 'unknown error'}`), { code: error?.code, statusCode: error?.statusCode });
  } finally {
    clearTimeout(timer);
  }
}

// Every value that goes into a ZCQL string passes through one of these two. Job names never do.
function int(value) {
  if (!/^\d{1,19}$/.test(String(value))) throw new Error('Refusing to put an unexpected number into ZCQL');
  return String(value);
}
function hash(value) {
  if (!/^[0-9a-f]{64}$/.test(String(value))) throw new Error('Refusing to put an unexpected value into ZCQL');
  return `'${value}'`;
}

// Numbers come back as strings. Booleans come back as true or as "true", depending on the call.
const toJob = (row) => ({
  id: String(row.ROWID),
  name: String(row.job_name),
  everyMinutes: Number(row.every_minutes),
  graceMinutes: Number(row.grace_minutes),
  enabled: row.enabled === true || row.enabled === 'true',
  startAt: Number(row.start_at) || 0,
  lastPingAt: Number(row.last_ping_at) || 0,
});

async function createStore(req) {
  // Admin scope: callers have a private URL or a key and are not Catalyst users, so there is no user to act as.
  // Always pass the app to the service class, so calls run with the scope you chose.
  const app = await zcAuth.init(req, { scope: 'admin' });
  const datastore = new Datastore(app);

  async function query(name, zcql) {
    const rows = await call(name, datastore.executeZCQLQuery(zcql));
    return (rows || []).map((row) => Object.values(row)[0]);
  }

  return {
    // Returns false if no job has this URL. When calls overlap, the last write wins, and both
    // times are right to within the length of a call.
    async ping(pingHash, now) {
      const rows = await query('save call', `UPDATE HeartbeatJobs SET last_ping_at = ${int(now)} WHERE ping_hash = ${hash(pingHash)}`);
      return rows.length > 0;
    },

    listJobs: async () => (await query('read jobs', `SELECT ${JOB_COLUMNS} FROM HeartbeatJobs LIMIT 300`)).map(toJob),

    // Returns the job, or null if the name is taken.
    async createJob({ name, everyMinutes, graceMinutes, pingHash, now }) {
      try {
        const row = await call('add job', datastore.table('HeartbeatJobs').insertRow({
          job_name: name, ping_hash: pingHash, every_minutes: everyMinutes, grace_minutes: graceMinutes,
          enabled: true, start_at: now, last_ping_at: 0,
        }));
        return toJob(row);
      } catch (error) {
        if (error.code !== 'DUPLICATE_VALUE') throw error;
        // The SDK can send an insert twice after a connection error, and then our own row is
        // the duplicate. The hash is new and random, so a row that has it is ours.
        const [row] = await query('find job', `SELECT ${JOB_COLUMNS} FROM HeartbeatJobs WHERE ping_hash = ${hash(pingHash)} LIMIT 1`);
        return row ? toJob(row) : null;
      }
    },

    // Returns null if there is no such job. The period starts again, so a change cannot make a job late at once.
    async changeJob(id, { everyMinutes, graceMinutes, enabled }, now) {
      const set = [`start_at = ${int(now)}`];
      if (everyMinutes !== undefined) set.push(`every_minutes = ${int(everyMinutes)}`);
      if (graceMinutes !== undefined) set.push(`grace_minutes = ${int(graceMinutes)}`);
      if (enabled !== undefined) set.push(`enabled = ${enabled === true}`);
      const [row] = await query('change job', `UPDATE HeartbeatJobs SET ${set.join(', ')} WHERE ROWID = ${int(id)}`);
      return row ? this.getJob(id) : null;
    },

    async getJob(id) {
      const [row] = await query('read job', `SELECT ${JOB_COLUMNS} FROM HeartbeatJobs WHERE ROWID = ${int(id)} LIMIT 1`);
      return row ? toJob(row) : null;
    },

    // It is no error if the job is already gone.
    deleteJob: (id) => query('delete job', `DELETE FROM HeartbeatJobs WHERE ROWID = ${int(id)}`),

    async recentOutages(since) {
      const rows = await query('read outages',
        `SELECT job_name, late_at, ended_at FROM HeartbeatOutages WHERE opened_at > ${int(since)} ORDER BY opened_at DESC LIMIT 50`);
      return rows.map((row) => ({ name: String(row.job_name), lateAt: Number(row.late_at), endedAt: Number(row.ended_at) }));
    },

    // When the checker last finished without an error. 0 means never.
    async lastCheckAt() {
      const [row] = await query('read checker', "SELECT finished_at FROM HeartbeatLock WHERE lock_name = 'check' LIMIT 1");
      return Number(row?.finished_at) || 0;
    },
  };
}

module.exports = { createStore };
