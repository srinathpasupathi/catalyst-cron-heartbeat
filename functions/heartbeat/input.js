'use strict';

const httpError = (status, message, headers = {}) => Object.assign(new Error(message), { status, headers });

const MAX_MINUTES = 60 * 24 * 40; // 40 days, so a monthly job fits

function parseId(text) {
  if (!/^\d{1,19}$/.test(text)) throw httpError(404, 'No such job');
  return text; // too large for a JavaScript number
}

function fields(body, allowed) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'Send a JSON object');
  const unknown = Object.keys(body).find((key) => !allowed.includes(key));
  if (unknown !== undefined) throw httpError(400, `Unknown field: ${unknown.slice(0, 50)}`);
  return body;
}

function minutes(value, name, min) {
  if (!Number.isInteger(value) || value < min || value > MAX_MINUTES) {
    throw httpError(400, `${name} must be a whole number from ${min} to ${MAX_MINUTES}`);
  }
  return value;
}

function parseNewJob(input) {
  const body = fields(input, ['name', 'every_minutes', 'grace_minutes']);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  // No control characters: the name goes into the subject of an email.
  if (!name || name.length > 100 || /[\p{C}\p{Zl}\p{Zp}]/u.test(name)) {
    throw httpError(400, 'name must be 1 to 100 characters on one line');
  }
  return {
    name,
    everyMinutes: minutes(body.every_minutes, 'every_minutes', 1),
    graceMinutes: minutes(body.grace_minutes, 'grace_minutes', 0),
  };
}

function parseChange(input) {
  const body = fields(input, ['every_minutes', 'grace_minutes', 'enabled']);
  if (!Object.keys(body).length) throw httpError(400, 'Send every_minutes, grace_minutes or enabled');
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw httpError(400, 'enabled must be true or false');
  return {
    everyMinutes: body.every_minutes === undefined ? undefined : minutes(body.every_minutes, 'every_minutes', 1),
    graceMinutes: body.grace_minutes === undefined ? undefined : minutes(body.grace_minutes, 'grace_minutes', 0),
    enabled: body.enabled,
  };
}

module.exports = { httpError, parseId, parseNewJob, parseChange };
