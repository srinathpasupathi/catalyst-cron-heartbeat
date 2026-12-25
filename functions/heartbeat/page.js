'use strict';
const crypto = require('node:crypto');
const { dueAt, lateAt, stateOf } = require('./schedule');

const CHECKER_SILENT_MS = 20 * 60_000; // four runs of the 5 minute schedule
const ORDER = ['late', 'due', 'waiting', 'ok', 'paused'];
const LABELS = { late: 'Late', due: 'Due, in grace time', waiting: 'Waiting for the first call', ok: 'On time', paused: 'Paused' };

const STYLE = `
:root{color-scheme:light dark;--bg:#fff;--text:#1c1f23;--soft:#5b626b;--line:#dfe3e8;--ok:#17693a;--late:#b3261e;--due:#7a5200}
@media(prefers-color-scheme:dark){:root{--bg:#15181c;--text:#eceff2;--soft:#a7afb8;--line:#333940;--ok:#7fd6a0;--late:#ffa59e;--due:#f0c674}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif}
main{max-width:44rem;margin:0 auto;padding:2rem 1rem}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 .25rem}
h2{font-size:1.125rem;margin:2.5rem 0 .5rem}
p{margin:0;color:var(--soft)}
.warning{margin-top:1rem;padding:.75rem;border:1px solid var(--late);color:var(--late);font-weight:600}
ul{list-style:none;margin:1.5rem 0 0;padding:0;border-top:1px solid var(--line)}
h2+ul{margin-top:0}
li{display:flex;flex-wrap:wrap;gap:.125rem 1rem;justify-content:space-between;padding:.75rem 0;border-bottom:1px solid var(--line)}
li span{overflow-wrap:anywhere}
time{white-space:nowrap}
small{flex-basis:100%;font-size:.875rem;color:var(--soft)}
.state{font-weight:600}
.ok{color:var(--ok)}.late{color:var(--late)}.due{color:var(--due)}.waiting,.paused{color:var(--soft)}
`;

const CSP = `default-src 'none'; style-src 'sha256-${crypto.createHash('sha256').update(STYLE).digest('base64')}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function time(ms) {
  const iso = new Date(ms).toISOString();
  return `<time datetime="${iso}">${iso.slice(0, 16).replace('T', ' ')} UTC</time>`;
}
const row = (name, state, label, detail) =>
  `<li><span>${escape(name)}</span><span class="state ${state}">${label}</span><small>${detail}</small></li>`;

function describe(job, state) {
  const last = job.lastPingAt ? `Last call ${time(job.lastPingAt)}` : 'No call yet';
  if (state === 'paused') return last;
  if (state === 'late') return `${last}. Late since ${time(lateAt(job))}`;
  if (state === 'due') return `${last}. Alert after ${time(lateAt(job))}`;
  return `${last}. Next call due by ${time(dueAt(job))}`;
}

function renderPage({ jobs, outages, lastCheckAt }, now) {
  // The state comes from the calls, not from the checker, so it is right even when the checker has stopped.
  const shown = jobs.map((job) => ({ job, state: stateOf(job, now) }))
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.job.name.localeCompare(b.job.name));
  const late = shown.filter(({ state }) => state === 'late').length;
  const title = !jobs.length ? 'No jobs yet' : late ? `${late} of ${jobs.length} jobs ${late === 1 ? 'is' : 'are'} late` : 'No job is late';
  const silent = now - lastCheckAt > CHECKER_SILENT_MS;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body><main>
<h1>${title}</h1>
<p>Updated ${time(now)}.${lastCheckAt ? ` Last check ${time(lastCheckAt)}.` : ''}</p>
${silent ? `<p class="warning">Alerts may not be sent. ${lastCheckAt ? `The last check without an error was ${time(lastCheckAt)}` : 'No check has finished without an error yet'}.</p>` : ''}
${shown.length ? `<ul>\n${shown.map(({ job, state }) => row(job.name, state, LABELS[state], describe(job, state))).join('\n')}\n</ul>` : ''}
<h2>Missed calls in the last 14 days</h2>
${outages.length ? `<ul>\n${outages.map((o) => row(o.name, o.endedAt ? 'ok' : 'late', o.endedAt ? 'Over' : 'Ongoing',
    o.endedAt ? `${time(o.lateAt)} to ${time(o.endedAt)}` : `Since ${time(o.lateAt)}`)).join('\n')}\n</ul>` : '<p>None</p>'}
</main></body>
</html>
`;
}

module.exports = { CSP, STYLE, renderPage };
