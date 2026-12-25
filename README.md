# Cron job heartbeat monitor on Catalyst by Zoho

A heartbeat monitor on [Catalyst by Zoho](https://catalyst.zoho.com/) that emails you when a scheduled job did not run: each job calls a private URL when it finishes, and a missing call is the alarm.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

What it does:

- Gives every job its own private URL.
- Expects a call every N minutes, plus a grace time that you choose.
- Sends one email when a call is missing and one when the job runs again.
- Shows all jobs on a small status page behind a private link.
- Shows the time of the last check on that page, and warns when the monitor itself has stopped checking.

## Status

**Run live on 25 December 2026** in the Development environment of a Catalyst project, India data centre, with made-up jobs. **No email has been sent by this app yet, so sending is not tested.** In the live test, the call to Catalyst Mail was replaced by a log line. [RESULTS.md](RESULTS.md) has the details.

- **Run live:** all routes, wrong keys and bad input, 20 checks at the same time, and a real schedule that opened an outage, ended it after a call and updated the time of the last check. The status page was looked at in a browser at desktop width and at 375 px.
- **Only tested locally:** the call to Catalyst Mail, failed emails, connections that break in the middle of a write, a run that crashes, and clock changes. There are 39 automated tests on Node 24. They run the real `@zcatalyst` packages against a small fake Data Store and Mail service (`test/fake-catalyst.js`).
- **Not tested:** a real email, the console steps for Mail, the job pool and the cron, the Production environment, other data centres, and many jobs over days.

Do step 9 below before you rely on this: it shows whether the email arrives.

## How it fits together

```text
your job, anywhere --POST /ping/...--> function heartbeat --> HeartbeatJobs
you --------------- /jobs, /status --> function heartbeat

Cron, every 5 minutes --> job function check_heartbeats --> HeartbeatOutages
                                       |                    HeartbeatLock
                                       +--> Catalyst Mail
```

| File | What it does |
|---|---|
| `functions/heartbeat/index.js` | Calls from jobs, the admin API, the status page |
| `functions/check_heartbeats/checker.js` | One check: open and end outages, send emails |
| `schedule.js`, the same in both folders | When a job is due and when it is late |
| `store.js` in each folder | All SDK calls |

## Quickest way

Clone the repo, open it in a coding agent, and paste the prompt from [PROMPT.md](PROMPT.md).

## Doing it yourself

You need Node.js 22 or later, a Catalyst project, and the Catalyst CLI (`npm install -g zcatalyst-cli`, then `catalyst login`).

1. Install the packages and run the tests.

   ```bash
   npm run setup
   npm test
   ```

2. Link the folder to your project. Check afterwards that the content of `catalyst.json` is unchanged. The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

   ```bash
   catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
   ```

3. In the console, open **CloudScale > Data Store** and create three tables. Names are case-sensitive.

   `HeartbeatJobs`

   | Column | Type | Settings |
   |---|---|---|
   | `job_name` | Var Char, 100 | **Is Unique**, Is Mandatory |
   | `ping_hash` | Var Char, 64 | **Is Unique**, Is Mandatory |
   | `every_minutes` | Int | Is Mandatory |
   | `grace_minutes` | Int | Is Mandatory |
   | `enabled` | Boolean | Is Mandatory |
   | `start_at` | BigInt | Is Mandatory |
   | `last_ping_at` | BigInt | Is Mandatory |

   `HeartbeatOutages`

   | Column | Type | Settings |
   |---|---|---|
   | `outage_key` | Var Char, 50 | **Is Unique**, Is Mandatory |
   | `job_id` | Var Char, 20 | Is Mandatory |
   | `job_name` | Var Char, 100 | Is Mandatory |
   | `counted_from` | BigInt | Is Mandatory |
   | `last_ping_at` | BigInt | Is Mandatory |
   | `late_at` | BigInt | Is Mandatory |
   | `opened_at` | BigInt | Is Mandatory |
   | `ended_at` | BigInt | Is Mandatory |
   | `alert_sent_at` | BigInt | Is Mandatory |
   | `recovery_sent_at` | BigInt | Is Mandatory |

   `HeartbeatLock`

   | Column | Type | Settings |
   |---|---|---|
   | `lock_name` | Var Char, 20 | **Is Unique**, Is Mandatory |
   | `run_owner` | Var Char, 36 | Is Mandatory |
   | `locked_until` | BigInt | Is Mandatory |
   | `finished_at` | BigInt | Is Mandatory |

   Leave all three empty. Times are in milliseconds since 1970, and 0 means "not yet". [Is Unique cannot be changed after the column exists](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/). Remove all permissions of the App User role on the three tables: both functions use admin scope and nobody else needs them.

4. In the console, open Mail and [add and verify a sender](https://docs.catalyst.zoho.com/en/sdk/javascript/v1/cloudscale/mail/send-email/).

5. Create two keys: one for the admin API, one for the link to the status page. Put the two **hashes** into the first config file and your addresses into the second. Git ignores both.

   ```bash
   npm run new-key
   npm run new-key
   cp functions/heartbeat/catalyst-config.example.json functions/heartbeat/catalyst-config.json
   cp functions/check_heartbeats/catalyst-config.example.json functions/check_heartbeats/catalyst-config.json
   ```

   | Variable | Function | Meaning |
   |---|---|---|
   | `ADMIN_KEY_HASH` | `heartbeat` | Hash of the admin key |
   | `STATUS_KEY_HASH` | `heartbeat` | Hash of the status key. Must be a different key |
   | `ALERT_FROM` | `check_heartbeats` | The verified sender |
   | `ALERT_TO` | `check_heartbeats` | One or more addresses, with commas between them |

6. Deploy, and note the URL of `heartbeat`. If it stops with "socket hang up", run it again.

   ```bash
   catalyst deploy --only functions:heartbeat,functions:check_heartbeats
   ```

7. In the console, open Job Scheduling.

   - Create a [job pool](https://docs.catalyst.zoho.com/en/job-scheduling/help/implementation/create-jobpool/) of type Function. Its memory [must be higher](https://docs.catalyst.zoho.com/en/job-scheduling/help/jobpool/key-concepts/) than the memory of `check_heartbeats`.
   - Create a [pre-defined cron](https://docs.catalyst.zoho.com/en/job-scheduling/help/implementation/submit-job-predefined-cron/) that runs every 5 minutes and submits a job for `check_heartbeats` to that pool. Set retries to 0, because the next run comes soon anyway.

8. Open `YOUR_FUNCTION_URL/status/YOUR_STATUS_KEY`. After the first run, the warning about missing checks goes away and the page shows the time of the last check.

9. Test the alarm. Create a job with `every_minutes` 1 and `grace_minutes` 0, wait for the email, and delete the job.

## Watch a job

Set `URL` to the function URL without a slash at the end, and `ADMIN` to the admin key.

```bash
curl -X POST "$URL/jobs" -H "x-admin-key: $ADMIN" -H "content-type: application/json" \
  -d '{"name":"Nightly backup","every_minutes":1440,"grace_minutes":90}'
```

The answer has a `ping_path`. It is shown only this once, because only its hash is stored. Call it at the **end** of the job, and only if the job worked:

```bash
0 3 * * * /opt/backup.sh && curl -fsS -m 30 --retry 5 -o /dev/null -X POST https://YOUR_FUNCTION_URL/ping/YOUR_TOKEN
```

`&&` skips the call when the script fails, so a failed job is reported like one that never ran. `--retry` matters: a call that gets lost becomes a false alarm.

In a program, send a `POST` with any body, and catch errors so that a problem with the monitor cannot break your job.

### The other routes

```bash
curl "$URL/jobs" -H "x-admin-key: $ADMIN"                       # all jobs and their state

curl -X POST "$URL/jobs/$JOB_ID" -H "x-admin-key: $ADMIN" \
  -H "content-type: application/json" -d '{"enabled":false}'    # pause. true resumes

curl -X POST "$URL/jobs/$JOB_ID" -H "x-admin-key: $ADMIN" \
  -H "content-type: application/json" -d '{"grace_minutes":120}'

curl -X DELETE "$URL/jobs/$JOB_ID" -H "x-admin-key: $ADMIN"     # the URL stops working at once
```

| Field | Rule |
|---|---|
| `name` | 1 to 100 characters, used once |
| `every_minutes` | 1 to 57,600 (40 days) |
| `grace_minutes` | 0 to 57,600 |

These limits and the maximum of 200 jobs are this repo's own choices.

| State | Meaning |
|---|---|
| `ok` | The last call came in time |
| `waiting` | New, no call yet, and not late |
| `due` | The period is over, the grace time is not |
| `late` | The grace time is over |
| `paused` | Not watched. Calls are still answered |

## When exactly do I get an email?

A job is late when `every_minutes` plus `grace_minutes` have passed since its last call. For a new, changed or resumed job the time starts at that moment. The check runs every 5 minutes, so the email comes up to 5 minutes later. A call that comes too late but before the next check sends nothing.

One silence is one outage, however long it lasts. When the job calls again, the outage ends and you get a second email. Changes from the same check go into one email. If you pause, change or delete a late job, its outage ends without an email.

### No cron expressions, on purpose

This monitor counts elapsed time and knows no time zones. Nothing can go wrong with them here, but your job may still run on local time, and then the time between two runs changes twice a year:

| Day | Time between two runs at 09:00 local time |
|---|---|
| Normal | 24 hours |
| Clocks go forward | 23 hours |
| Clocks go back | 25 hours |

So give a daily job on local time **more than 60 minutes of grace**, or schedule it in UTC. Jobs in the hour that is skipped or repeated at night can be left out or run twice, depending on your scheduler.

| Job | `every_minutes` | `grace_minutes`, as a start |
|---|---|---|
| Every 15 minutes | 15 | 10 |
| Hourly | 60 | 20 |
| Daily | 1440 | 90 |
| Weekly | 10080 | 180 |
| Monthly | 44640 (31 days) | 1440 |
| Monday to Friday | 4320 (3 days) | 90. A miss in the middle of the week is found late |

The call comes at the end of the job. If a job takes 5 minutes on one day and 50 on the next, the grace time has to cover those 45 minutes as well.

All times on the page and in emails are UTC.

## Things that can catch you out

- **Do not watch jobs of the same Catalyst project with this.** If the project has a problem, the jobs and the monitor stop together. Use it for jobs that run somewhere else.
- **The monitor can stop too.** The status page warns when no check has finished without an error for 20 minutes, but somebody has to look. If you need to be sure, let another monitor watch that page for the words "Alerts may not be sent".
- **Anyone with the URL can say that the job ran.** Treat it like a password. If it leaks, delete the job and create it again. The path can appear in the logs of proxies and schedulers.
- **Only `POST` counts.** Chat and mail programs open links to show a preview, and such a `GET` would hide a failed job.
- **The status page link holds a key.** It stays in the browser history. The page shows job names and times, never the private URLs.
- **An email can arrive twice.** It is marked as sent after it was sent, so a crash in between repeats it. The SDK can also send a request again after a connection error. A lost alert would be worse.
- **A failed email is tried again** on every run while the job is late. News that a job runs again is dropped after a day. Until the email is out, the run ends as failed, so you see it in Job Scheduling.
- **Two checks at the same time.** Each check first adds a row to HeartbeatLock. `lock_name` is unique, so one of several overlapping checks can do that and the others stop. A conditional UPDATE is not a lock; use an insert into a unique column. After a crash, checks can pause for up to 16 minutes until the lease ends.
- **Keep the unique columns.** `outage_key` holds the job and its last call. That is why one silence cannot become two outages.
- **After an outage of the monitor**, calls may be missing for all jobs at once. Then one email lists them all.
- **The SDK needs Node 22 or later.** With Node 20, `npm install @zcatalyst/auth` installs the old 0.0.4 without an error. This repo pins the 1.x versions and uses the `node24` stack.
- **A deploy replaces the environment variables** of a function with the ones in its `catalyst-config.json`. Change them there, not only in the console.
- **Catalyst can answer 429** before the function runs when many calls come at once. `curl --retry` tries those again. It helps to start jobs at different minutes.
- Outages are kept. The page shows up to 50 from the last 14 days.
- Create the cron in the console. [Pre-defined crons](https://docs.catalyst.zoho.com/en/job-scheduling/help/cron/key-concepts/) can be moved to Production when you deploy the project there. Crons created from code are not moved.

## When not to use this

- You need an alarm within a minute, SMS or phone calls, or an on-call plan.
- You need real cron expressions, or a rule like "only on workdays".
- You want to know why a job failed. This only knows that no call came.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-feed-digest](https://github.com/srinathpasupathi/catalyst-feed-digest): read RSS and Atom feeds and make one digest a day
- [catalyst-scheduled-reports](https://github.com/srinathpasupathi/catalyst-scheduled-reports): email a daily or weekly report from a table, once per period
- [catalyst-uptime-monitor](https://github.com/srinathpasupathi/catalyst-uptime-monitor): check sites on a schedule and show a status page
- [catalyst-form-backend](https://github.com/srinathpasupathi/catalyst-form-backend): receive forms from a static site

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT
