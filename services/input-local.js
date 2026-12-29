'use strict';
// How the input method of this computer (apps/input-macos) reaches this engine for a speech token ("Voice input" in docs/design/input.md). Every
// start writes <data home>/input-speech.json (mode 0600): the port and a new random token. Only a process of this person can read it, and
// routes/input.js accepts the token from a direct request of this computer only. No key and no login is in the file.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const FILE_NAME = 'input-speech.json';
let token = '';

function publishInputAccess({ root, port, log = message => console.warn(message) }) {
  token = crypto.randomBytes(32).toString('hex');
  const file = path.join(root, FILE_NAME);
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify({ port: Number(port), token })}\n`, { mode: 0o600 });
    fs.renameSync(temp, file);
  } catch (error) {
    token = '';
    fs.rmSync(temp, { force: true });
    log(`Input method: could not write ${file}: ${error.code || error.message}`);
  }
}

function isInputToken(given) {
  if (!token || typeof given !== 'string' || given.length !== token.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(token));
}

module.exports = { FILE_NAME, publishInputAccess, isInputToken };
