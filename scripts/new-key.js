'use strict';
// Prints a random key and its SHA-256 hash. The hash goes into catalyst-config.json, the key stays with you.
const crypto = require('node:crypto');

const key = crypto.randomBytes(24).toString('hex');
console.log(`key:  ${key}`);
console.log(`hash: ${crypto.createHash('sha256').update(key).digest('hex')}`);
