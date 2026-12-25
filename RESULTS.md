# Test results

What happened when this app ran on a live Catalyst project. All jobs were made up.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

## Setup

| | |
|---|---|
| Test date | 25 December 2026 |
| Catalyst environment | Development, shared with other tests |
| Data centre | India (`.in`) |
| Functions | Advanced I/O and Job, stack `node24` |
| Tables | Columns created as in the README, App User role without permissions |
| Schedule | Every 2 minutes instead of 5, to save time. The job pool and the cron were created through the API, not in the console |

These are observations from one morning, not guarantees.

**No email was sent.** In the deployed test copy, the call to Catalyst Mail was replaced by a line that logs the subject and the text. Everything around it ran as in this repo, including the marks for sent messages. "Email attempt" below means that this line was reached. Whether Catalyst Mail accepts and delivers the message is not tested.

## Requests

```text
POST   /jobs, new job                            201  state: waiting, ping_path shown
POST   /jobs, same name again                    409  A job with this name exists
POST   /jobs, every_minutes 0                    400
POST   /jobs, body is not JSON                   400
GET    /jobs, no key                             401
POST   /ping/TOKEN                               200  OK
GET    /ping/TOKEN                               405  Use POST
POST   /ping/, unknown token                     404
POST   /ping/TOKEN in capitals                   404
POST   /jobs/ID, enabled false                   200  state: paused
POST   /jobs/ID, three fields at once            200  all three changed
POST   /ping/TOKEN, job paused                   200  OK
POST   /jobs/ID, enabled true                    200  state: ok, the period starts again
POST   /jobs/999                                 404  No such job
DELETE /jobs/ID                                  200
DELETE /jobs/ID, again                           200
POST   /ping/TOKEN, job deleted                  404
GET    /status/, wrong key                       404
```

- The `UPDATE` behind `/ping` returned the changed row for a known token and an empty list for an unknown one. That is how the function knows when to answer 404.
- An HTTP `DELETE` reaches the function.
- The `curl` line from the README ended with exit code 0.
- 25 calls at the same time, 3 rounds: all answered with 200, in the last round with `--retry 5`.
- 20 requests inside one function to create a job with the same name, 3 runs: 1 created, 19 refused, every time.

## Twenty checks at the same time

The check ran in a temporary function that started 20 of them together with `Promise.all`. That function is not part of this repo.

| Situation | Runs | Did the work | Skipped | Lock rows after | Outages opened | Email attempts |
|---|---|---|---|---|---|---|
| A job is late, no lock row yet | 1 | 1 | 19 | 1 | 1 | 1, `No call from: Alarm test` |
| A job is late, an expired lock row is in the way | 2 | 1 | 19 | 1 | 1 | 1 |
| Again right after the first run | 1 | 0 | 20 | 1 | 0 | 0 |
| The same job is still late, expired lock row | 3 | 1 | 19 | 1 | 0 | 0 |
| The job has called again, expired lock row | 3 | 1 | 19 | 1 | 0, one ended | 1, `Running again: Alarm test` |

Numbers are per run and were the same in each run of a line.

With `ALERT_FROM` and `ALERT_TO` missing, a run reported `ALERT_FROM and ALERT_TO are not set`, and the time of the last good check did not move.

## The schedule

One job with `every_minutes` 1 and `grace_minutes` 0. Times are UTC.

| Time | What happened |
|---|---|
| 04:17:52 | Last call from the job |
| 04:19:56 | First scheduled run: outage opened, one email attempt. The page said `1 of 5 jobs is late` and `Ongoing` |
| 04:20:16 | The job called |
| 04:22:11 | Second run: the outage ended with the time of that call. The job was late again by then, so a new outage was opened |
| 04:23:56 | Third run: nothing new. The time of the last check on the page moved to 04:23 |

The runs came 105 to 136 seconds apart, not exactly 120.

## The status page

Before the first check, the page said `Alerts may not be sent`. After it, the warning was gone.

At 1,202 px and at 375 px, everything was readable, with no sideways scrolling and no error in the browser console. A job name with HTML in it was shown as text. Two things were changed after this look: dates no longer break in the middle, and the page now always shows the time of the last check. The changed page was deployed and looked at again.

## Not tested live

- **Sending a real email**, and what Catalyst Mail does with a wrong sender
- The console steps for Mail, the job pool and the cron
- Connections that break in the middle of a write, and a run that crashes. The local tests cover these
- Production environment and other data centres
- Many jobs over days, and a job that is late by its grace time on a real schedule
