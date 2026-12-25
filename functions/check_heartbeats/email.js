'use strict';

const time = (ms) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
// A line break in a job name must not end up in a mail header.
const oneLine = (text) => String(text).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();

/** One plain-text email for everything that changed. */
function buildEmail(missed, recovered) {
  const names = (list) => list.map((outage) => oneLine(outage.jobName)).join(', ');
  const title = [];
  if (missed.length) title.push(`No call from: ${names(missed)}`);
  if (recovered.length) title.push(`Running again: ${names(recovered)}`);
  const lines = [];
  for (const outage of missed) {
    lines.push(
      `NO CALL ${oneLine(outage.jobName)}`,
      `Last call: ${outage.lastPingAt ? time(outage.lastPingAt) : 'never'}`,
      `Expected at the latest: ${time(outage.lateAt)}, grace time included`,
      ''
    );
  }
  for (const outage of recovered) {
    const minutes = Math.max(1, Math.round((outage.endedAt - outage.lateAt) / 60_000));
    lines.push(
      `RUNNING AGAIN ${oneLine(outage.jobName)}`,
      `Called at: ${time(outage.endedAt)}`,
      `Late since: ${time(outage.lateAt)} (${minutes} min)`,
      ''
    );
  }
  const subject = title.join('. ');
  return {
    subject: subject.length > 150 ? `${subject.slice(0, 147)}...` : subject,
    content: lines.join('\n').trimEnd(),
  };
}

module.exports = { buildEmail };
