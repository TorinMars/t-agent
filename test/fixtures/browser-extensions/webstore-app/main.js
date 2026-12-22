'use strict';
// Test entry of the real app (test/browser-app-webstore-electron.test.js): the app of apps/browser with its Chrome Web Store client pointed at a
// local stand-in of the update service and at the test's publisher key. The app itself reads neither from the environment or a setting; this
// entry passes them as arguments, from the file the test writes next to the profile.
const fs = require('node:fs');
const path = require('node:path');

const app = path.join(__dirname, '..', '..', '..', '..', 'apps', 'browser', 'main');
const webstore = require(path.join(app, 'webstore.js'));
const given = JSON.parse(fs.readFileSync(path.join(process.env.TAGENT_BROWSER_USER_DATA, 'webstore-test.json'), 'utf8'));
const create = webstore.createWebStore;
webstore.createWebStore = options => create({ ...options, ...given });
require(path.join(app, 'index.js'));
