'use strict';

function readConfig(env) {
  return {
    from: (env.ALERT_FROM || '').trim(),
    to: (env.ALERT_TO || '').split(',').map((part) => part.trim()).filter(Boolean),
  };
}

module.exports = { readConfig };
