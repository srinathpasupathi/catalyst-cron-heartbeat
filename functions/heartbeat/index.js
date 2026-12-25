'use strict';
const crypto = require('node:crypto');
const { httpError, parseId, parseNewJob, parseChange } = require('./input');
const { CSP, renderPage } = require('./page');
const { dueAt, lateAt, stateOf } = require('./schedule');
const { createStore } = require('./store');

const DAY = 86_400_000;
const MAX_JOBS = 200;
const MAX_BODY_BYTES = 16 * 1024;
const PING_TRIES = 3;

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

module.exports = async (req, res) => {
  try {
    const [, area, id, ...rest] = new URL(req.url, 'http://localhost').pathname.replace(/\/+$/, '').split('/');
    if (rest.length) throw httpError(404, 'Not found');
    if (area === 'ping' && id) return await ping(req, res, id);
    if (area === 'status' && id) return await status(req, res, id);
    if (area === 'jobs') return await jobs(req, res, id);
    throw httpError(404, 'Not found');
  } catch (error) {
    if (error?.status) return json(res, error.status, { error: error.message }, error.headers);
    // These two fields only: an SDK error can carry request headers, with tokens in them.
    console.error(`heartbeat failed: ${error?.code || ''} ${error?.message || 'no message'}`);
    return json(res, 503, { error: 'Not available right now, please try again' }, { 'Retry-After': '5' });
  }
};

async function ping(req, res, token) {
  // POST only. Chat and mail programs open links to show a preview, and such a GET must not count as a finished job.
  if (req.method !== 'POST') throw httpError(405, 'Use POST', { Allow: 'POST' });
  // Lower case only, and the lookup is by hash: "=" in ZCQL ignores upper and lower case.
  if (!/^[0-9a-f]{48}$/.test(token)) throw httpError(404, 'Not found');
  const now = Date.now();
  const store = await createStore(req);
  for (let attempt = 1; ; attempt++) {
    try {
      if (!(await store.ping(sha256(token), now))) throw httpError(404, 'Not found');
      return send(res, 200, 'text/plain', 'OK\n');
    } catch (error) {
      // A call that gets lost here would become a false alarm.
      const busy = error.statusCode === 429 || error.code === 'TOO_MANY_REQUESTS';
      if (!busy || attempt === PING_TRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 400 * attempt));
    }
  }
}

async function status(req, res, key) {
  if (req.method !== 'GET') throw httpError(405, 'Use GET', { Allow: 'GET' });
  if (!matches(key, 'STATUS_KEY_HASH')) throw httpError(404, 'Not found');
  const now = Date.now();
  const store = await createStore(req);
  const [list, outages, lastCheckAt] = await Promise.all([store.listJobs(), store.recentOutages(now - 14 * DAY), store.lastCheckAt()]);
  return send(res, 200, 'text/html', renderPage({ jobs: list, outages, lastCheckAt }, now), { 'Content-Security-Policy': CSP });
}

async function jobs(req, res, id) {
  if (!matches(req.headers['x-admin-key'], 'ADMIN_KEY_HASH')) throw httpError(401, 'Wrong or missing x-admin-key');
  const now = Date.now();
  const route = `${req.method}${id === undefined ? '' : ' id'}`;

  if (route === 'GET') {
    const list = await (await createStore(req)).listJobs();
    return json(res, 200, { jobs: list.map((job) => present(job, now)) });
  }
  if (route === 'POST') {
    const input = parseNewJob(await readJson(req));
    const store = await createStore(req);
    // The checker reads up to 300 jobs in one query. Requests that overlap can pass this check by a few, which does no harm.
    if ((await store.listJobs()).length >= MAX_JOBS) throw httpError(409, `There are already ${MAX_JOBS} jobs`);
    const token = crypto.randomBytes(24).toString('hex');
    const job = await store.createJob({ ...input, pingHash: sha256(token), now });
    if (!job) throw httpError(409, 'A job with this name exists');
    // Only the hash is stored, so this is the one time the address can be shown.
    return json(res, 201, { job: present(job, now), ping_path: `/ping/${token}` });
  }
  if (route === 'POST id') {
    const rowId = parseId(id);
    const change = parseChange(await readJson(req));
    const job = await (await createStore(req)).changeJob(rowId, change, now);
    if (!job) throw httpError(404, 'No such job');
    return json(res, 200, { job: present(job, now) });
  }
  if (route === 'DELETE id') {
    const rowId = parseId(id);
    await (await createStore(req)).deleteJob(rowId);
    return json(res, 200, { deleted: rowId });
  }
  throw httpError(405, 'Method not allowed', { Allow: id === undefined ? 'GET, POST' : 'POST, DELETE' });
}

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

const present = (job, now) => ({
  id: job.id,
  name: job.name,
  every_minutes: job.everyMinutes,
  grace_minutes: job.graceMinutes,
  state: stateOf(job, now),
  last_call_at: iso(job.lastPingAt),
  next_call_due_at: job.enabled ? iso(dueAt(job)) : null,
  alert_after: job.enabled ? iso(lateAt(job)) : null,
});

function matches(given, variable) {
  const { ADMIN_KEY_HASH, STATUS_KEY_HASH } = process.env;
  for (const hash of [ADMIN_KEY_HASH, STATUS_KEY_HASH]) {
    if (!/^[0-9a-f]{64}$/.test(hash || '')) throw new Error('ADMIN_KEY_HASH and STATUS_KEY_HASH must both be SHA-256 hashes');
  }
  // The status key is part of an address and is easier to leak.
  if (ADMIN_KEY_HASH === STATUS_KEY_HASH) throw new Error('ADMIN_KEY_HASH and STATUS_KEY_HASH must be different');
  return typeof given === 'string'
    && crypto.timingSafeEqual(Buffer.from(sha256(given), 'hex'), Buffer.from(process.env[variable], 'hex'));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw httpError(413, 'Body is too large');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw httpError(400, 'Body is not valid JSON');
  }
}

const json = (res, status, body, headers) => send(res, status, 'application/json', JSON.stringify(body), headers);

function send(res, status, type, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': `${type}; charset=utf-8`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex',
    ...headers,
  });
  res.end(body);
}
