# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

Heartbeat monitor for scheduled jobs on Catalyst by Zoho. Two Node functions, three Data Store tables, one cron.

## Layout

- `functions/heartbeat`: Advanced I/O function. `index.js` has the routes, `input.js` checks input, `page.js` makes the status page, `store.js` has all SDK calls.
- `functions/check_heartbeats`: job function. `checker.js` has the rules, `email.js` the text, `store.js` all SDK calls.
- `schedule.js`: when a job is due or late. The same file in both folders, because each function is deployed from its own folder. Change both. A test compares them.
- `test/fake-catalyst.js`: a fake Data Store and Mail. It knows only the queries in the two `store.js` files.

## Commands

- `npm run setup` installs the packages of both functions. `npm test` runs everything. Use Node 22 or later.
- `npm run new-key` prints a key and its hash.
- Deploy: `catalyst deploy --only functions:heartbeat,functions:check_heartbeats`. Ask the user first.

## Catalyst rules this code relies on

- Use `@zcatalyst/*` 1.x, not `zcatalyst-sdk-node`. On Node 20 an unpinned install silently gives 0.0.x.
- `zcAuth.init(context, { scope: 'admin' })` works in a job function because it reads `context.catalystHeaders`. In Advanced I/O pass `req`. Always give the scope.
- Always pass the app to the service class, so calls run with the scope you chose.
- An insert into a unique column is the claim. A conditional UPDATE is not a lock.
- The SDK can send a write twice after a connection error, so `DUPLICATE_VALUE` can mean our own row. Read `run_owner` or `ping_hash`.
- SDK calls have no timeout. API errors are plain objects, and some errors hold request headers with tokens: log only status, code and message.
- ZCQL returns rows as `{ TableName: {...} }`, numbers as strings, and at most 300 rows by default. ROWID is too large for a JavaScript number.
- `=` in ZCQL ignores upper and lower case. A unique column does not. Tokens are lower case hex and are looked up by hash.
- `Mail` is the class name in `@zcatalyst/mail`.
- In `catalyst.json` the key for the functions folder is `source`.

## Do not change

- Do not accept `GET` for `/ping`. Link previews would count as finished jobs.
- Do not answer 200 to a call that was not saved. The job must be able to try again.
- Do not store or log the token of a job. Only its hash is kept.
- `outage_key` is job id plus the time that the silence is counted from. Do not use the current time in it: every check would send an alert.
- Do not mark an email as sent before sending it.
- Do not set `finished_at` after a run with errors. The status page uses it to warn.
- Do not make the lease shorter than 15 minutes, the time a job function can run by default.
- Do not put job names into ZCQL. They are sent as JSON rows. Numbers go through `int()`, hashes through `hash()`.
- Do not commit the `catalyst-config.json` files.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
