#!/usr/bin/env node
// One search, name search or Java definition for services/file-tool-run.js, run as the terminal user (the parent spawns this script with that
// uid/gid). The request is JSON on standard input; the answer is JSON lines on standard output (see services/file-tool-run.js).
const fs = require('node:fs');

const send = message => fs.writeSync(1, `${JSON.stringify(message)}\n`);

(async () => {
  try {
    const request = JSON.parse(fs.readFileSync(0, 'utf8'));
    if (request.op === 'search') send({ done: await require('../services/file-search').searchFiles(request.root, request, item => send({ item })) });
    else if (request.op === 'names') send({ done: await require('../services/file-search').nameFiles(request.root, request) });
    else if (request.op === 'definition') send({ done: await require('../services/java-definition').resolveDefinition(request.root, request) });
    else send({ error: 'FILE_OPERATION_FAILED' });
  } catch (error) {
    send({ error: /^[A-Z0-9_]+$/.test((error && error.message) || '') ? error.message : 'FILE_OPERATION_FAILED', status: error && error.statusCode });
  }
})();
