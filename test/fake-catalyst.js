'use strict';
// A small stand-in for the Data Store and Mail endpoints, so the tests run the real @zcatalyst
// packages over real HTTP. It knows only the queries in the two store.js files and fails on
// anything else. Values come back in mixed types: numbers as strings, booleans as "true" from an
// insert and as true from ZCQL. As on a live project, "=" in ZCQL ignores upper and lower case
// and a unique column does not. It is not Catalyst: a pass here says nothing about the live service.
const http = require('node:http');

const TABLES = {
  HeartbeatJobs: { unique: ['job_name', 'ping_hash'], columns: ['job_name', 'ping_hash', 'every_minutes', 'grace_minutes', 'enabled', 'start_at', 'last_ping_at'] },
  HeartbeatOutages: { unique: ['outage_key'], columns: ['outage_key', 'job_id', 'job_name', 'counted_from', 'last_ping_at', 'late_at', 'opened_at', 'ended_at', 'alert_sent_at', 'recovery_sent_at'] },
  HeartbeatLock: { unique: ['lock_name'], columns: ['lock_name', 'run_owner', 'locked_until', 'finished_at'] },
};
const PROJECT = '/baas/v1/project/123';

// What Catalyst adds to a request, and puts into context.catalystHeaders of a job function.
const HEADERS = {
  'x-zc-projectid': '123', 'x-zc-project-key': '456', 'x-zc-project-domain': 'example.invalid', 'x-zc-environment': 'Development',
  'x-zc-admin-cred-type': 'token', 'x-zc-admin-cred-token': 'fake-admin-token',
};

const fail = (status, code, message = code) => { throw Object.assign(new Error(message), { status, code }); };

async function startFakeCatalyst() {
  const fake = {
    tables: Object.fromEntries(Object.keys(TABLES).map((name) => [name, []])),
    emails: [],
    requests: [],
    // (request) => action. 'lose-answer': do it, then cut the connection. 'busy': 429. 'broken': 500.
    // Or a promise to wait for before the work is done.
    intercept: () => {},
  };
  let nextId = 9007199254740993n; // too large for a JavaScript number, on purpose

  const shape = (row, columns, fromZcql) => Object.fromEntries(columns.map((column) => {
    const value = row[column];
    if (value === undefined || value === null) return [column, null];
    return [column, typeof value === 'boolean' && fromZcql ? value : String(value)];
  }));

  function check(table, columns) {
    if (!TABLES[table]) fail(404, 'INVALID_NAME', table);
    for (const column of columns) if (column !== 'ROWID' && !TABLES[table].columns.includes(column)) fail(400, 'INVALID_COLUMN', column);
  }

  function parse(text) {
    if (text.startsWith("'")) return text.slice(1, -1);
    return text === 'true' || text === 'false' ? text === 'true' : BigInt(text);
  }

  function matching(table, where) {
    const conditions = (where ? where.split(' AND ') : []).map((condition) => {
      const [, column, operator, text] = /^(\w+) (=|>) ('[^']*'|\d+)$/.exec(condition) || fail(400, 'ZCQL QUERY ERROR', condition);
      check(table, [column]);
      const wanted = parse(text);
      return (row) => {
        if (typeof wanted === 'string') return String(row[column]).toLowerCase() === wanted.toLowerCase();
        const value = BigInt(row[column]);
        return operator === '=' ? value === wanted : value > wanted;
      };
    });
    return fake.tables[table].filter((row) => conditions.every((matches) => matches(row)));
  }

  async function zcql(query) {
    let m = /^SELECT ([\w, ]+) FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY (\w+) (ASC|DESC))? LIMIT (\d+)$/.exec(query);
    if (m) {
      const [, list, table, where, order, way, limit] = m;
      const columns = list.split(', ');
      check(table, columns);
      if (Number(limit) > 300) fail(400, 'ZCQL QUERY ERROR', 'ZCQL CANNOT HAVE MORE THAN 300 ROWS in LIMIT');
      const rows = matching(table, where);
      if (order) rows.sort((a, b) => Number(BigInt(a[order]) - BigInt(b[order])) * (way === 'ASC' ? 1 : -1));
      return rows.slice(0, Number(limit)).map((row) => ({ [table]: shape(row, columns, true) }));
    }
    m = /^DELETE FROM (\w+) WHERE (.+)$/.exec(query);
    if (m) {
      const gone = matching(m[1], m[2]);
      fake.tables[m[1]] = fake.tables[m[1]].filter((row) => !gone.includes(row));
      return [{ [m[1]]: { DELETED_ROWS_COUNT: gone.length } }];
    }
    m = /^UPDATE (\w+) SET (.+) WHERE (.+)$/.exec(query);
    if (!m) fail(400, 'ZCQL QUERY ERROR', `unexpected ZCQL: ${query}`);
    const [, table, changes, where] = m;
    // A conditional UPDATE is not a lock, so overlapping updates all pass the same WHERE here.
    const rows = matching(table, where);
    await new Promise((resolve) => setTimeout(resolve, 5));
    return rows.map((row) => {
      for (const change of changes.split(', ')) {
        const [, column, text] = /^(\w+) = ('[^']*'|true|false|\d+)$/.exec(change) || fail(400, 'ZCQL QUERY ERROR', change);
        check(table, [column]);
        const value = parse(text);
        row[column] = typeof value === 'bigint' ? Number(value) : value;
      }
      return { [table]: shape(row, Object.keys(row), true) };
    });
  }

  function insert(table, input) {
    check(table, Object.keys(input));
    const { unique, columns } = TABLES[table];
    if (columns.some((column) => input[column] === undefined)) fail(400, 'MANDATORY_COLUMN_MISSING');
    if (unique.some((column) => fake.tables[table].some((row) => row[column] === input[column]))) fail(409, 'DUPLICATE_VALUE');
    const row = { ROWID: String(nextId++), ...input };
    fake.tables[table].push(row);
    return shape(row, Object.keys(row), false);
  }

  function run({ method, path, body }) {
    if (path === '/query') return zcql(JSON.parse(body).query);
    if (path === '/email/send') {
      const fields = {};
      for (const [, name, value] of body.matchAll(/name="(\w+)"\r\n[^\r]*\r\n\r\n([\s\S]*?)\r\n--/g)) fields[name] = value;
      fake.emails.push(fields);
      return { ...fields, to_email: fields.to_email.split(',') };
    }
    const m = /^\/table\/(\w+)\/row$/.exec(path);
    if (m && method === 'POST') return JSON.parse(body).map((row) => insert(m[1], row));
    return fail(404, 'INVALID_URL', path);
  }

  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const request = { method: req.method, path: req.url.replace(PROJECT, ''), body, auth: req.headers.authorization };
    fake.requests.push(request);
    const action = await fake.intercept(request);
    let status = 200;
    let data;
    try {
      if (request.auth !== 'Zoho-oauthtoken fake-admin-token') fail(401, 'INVALID_TOKEN');
      if (action === 'busy') fail(429, 'TOO_MANY_REQUESTS');
      if (action === 'broken') fail(500, 'INTERNAL_SERVER_ERROR', 'internal detail');
      data = await run(request);
    } catch (error) {
      status = error.status || 400;
      data = { error_code: error.code, message: error.message };
    }
    if (action === 'lose-answer') return req.socket.destroy();
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.X_ZOHO_CATALYST_CONSOLE_URL = `http://127.0.0.1:${server.address().port}`;
  fake.stop = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return fake;
}

module.exports = { startFakeCatalyst, HEADERS };
