// PM2 definition of the always-on Android emulator of TM1, used by agents to debug and test
// the app at any moment ("Testing on the emulator" in docs/design/android-app.md).
// Start: pm2 start apps/android/emulator.ecosystem.config.js
const path = require('path');

module.exports = {
  apps: [
    {
      name: 'android-emulator',
      script: path.join(__dirname, '..', '..', 'scripts', 'android-emulator.sh'),
      interpreter: 'bash',
      autorestart: true,
      restart_delay: 10000,
      max_restarts: 20,
      min_uptime: '30s',
      kill_timeout: 30000,
    },
  ],
};
