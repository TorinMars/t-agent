// PM2: the nightly full test run of origin/main at 04:30, this machine's time ("Nightly full run" in docs/design/page-bundles-and-tests.md).
// Register from the main checkout: pm2 start ecosystem.nightly-test.config.js && pm2 save
// PM2 starts the script once at registration too: it exits at once outside 04:30 to 04:40.
const path = require('node:path');
const { toolPath } = require('./scripts/nightly-test');

module.exports = {
  apps: [{
    name: 'tagent-nightly-test',
    script: path.join(__dirname, 'scripts', 'nightly-test.js'),
    interpreter: process.execPath,
    cwd: __dirname,
    cron_restart: '30 4 * * *',
    autorestart: false,
    kill_timeout: 15000,
    // PM2 keeps the environment of the registering shell: no token or T-Agent address of it may be stored.
    filter_env: ['TA_', 'TAGENT', 'CLAUDE', 'ANTHROPIC', 'TOKEN', 'SECRET', 'PASSWORD', 'API_KEY'],
    env: { PATH: toolPath('/opt/homebrew/bin'), LANG: 'en_US.UTF-8' }, // not the registering shell's PATH
  }],
};
