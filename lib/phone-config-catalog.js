'use strict';
// The settings of the Android app that `tcli phone config` reads and changes ("Phone settings" in docs/design/phone-settings.md). Pure data: titles,
// types, choices and levels live on the engine, so that a phone cannot lower a level and an English title does not depend on the phone's language. The
// phone reports only values (and what stands in the way of a change); apps/android/app/src/main/java/local/tagent/android/core/PhoneConfig.kt has the same
// ids of the `phone` entries (test/phone-config.test.js checks).
//
// An entry: { id, title, type ('boolean' | 'enum' | 'integer' | 'list' | 'info'), level ('normal' | 'confirm' | 'page', or (old, next) -> level),
// home ('phone': the phone applies it; 'engine': the engine's own setting, changed here through the engine's service, never stored twice),
// description?, values? (enum, or the items of a list), min?, max?, step? }.

const whenOn = (old, next) => (next === true ? 'confirm' : 'normal');
const always = () => 'confirm';
const whenOff = (old, next) => (next === false ? 'confirm' : 'normal');

const GESTURE_SLOTS = [['tap', 'Tap'], ['doubleTap', 'Double tap'], ['sideShort', 'Short swipe sideways'], ['sideLong', 'Long swipe sideways'], ['hold', 'Pull out and hold'],
  ['upShort', 'Short swipe up'], ['upLong', 'Long swipe up'], ['downShort', 'Short swipe down'], ['downLong', 'Long swipe down']];
const GESTURE_ACTIONS = ['none', 'passTap', 'back', 'home', 'recents', 'notifications', 'quickSettings', 'openApp', 'select', 'screenshot', 'lockScreen', 'openMusic',
  'mediaPlayPause', 'mediaNext', 'mediaPrevious', 'recentClipboard', 'sendClipboard'];
// Actions that send data off the phone or capture the screen ask the person.
const SENSITIVE_ACTIONS = new Set(['screenshot', 'recentClipboard', 'sendClipboard', 'select']);
const actionsFor = slot => (slot === 'hold' ? ['none', 'select'] : GESTURE_ACTIONS.filter(action => action !== 'select' && (action !== 'passTap' || slot === 'tap')));

const entries = [];
const add = entry => entries.push({ home: 'phone', level: 'normal', ...entry });
const bool = (id, title, more = {}) => add({ id, title, type: 'boolean', ...more });
const choice = (id, title, values, more = {}) => add({ id, title, type: 'enum', values, ...more });
const number = (id, title, min, max, step, more = {}) => add({ id, title, type: 'integer', min, max, step, ...more });
const info = (id, title, more = {}) => add({ id, title, type: 'info', level: 'page', ...more });

// ---- App settings ----
info('app.version', 'App version');
info('app.engine', 'Signed in to');
info('app.language', 'Language of the app', { description: 'Follows the language chosen on the T-Agent page.' });
info('app.allow-agent-changes', 'Let T-Agent agents change settings', { description: 'Changed only on the phone, in App settings.' });
bool('app.edge-drawer', 'Left edge opens the task list');
bool('app.auto-install-updates', 'Install updates automatically', { level: whenOn });
bool('app.lock', 'Lock the app', { level: 'page', description: 'Turning it on or off asks for the phone\'s own screen lock: do it on the phone.' });

// ---- Notifications ----
bool('notifications.enabled', 'Notifications', {
  level: whenOff, description: 'The app\'s live connection. Off: the phone hears nothing from T-Agent any more, this command included, until it is turned on on the phone.',
});
info('notifications.permission', 'Permission to show notifications');
info('notifications.battery', 'Battery limits lifted for the app');

// ---- Floating ball ----
info('ball.accessibility', 'Floating ball accessibility service', { description: 'Turned on only in Android\'s accessibility settings, on the phone.' });
bool('ball.show', 'Show the floating line', { level: whenOn });
bool('ball.status-edge', 'Status on the edge');
add({ id: 'ball.status-parts', title: 'Parts of the status on the edge', type: 'list', values: ['vpn', 'notifications', 'skip-ads'] });
bool('ball.fan', 'Long press shows all actions');
bool('ball.fan-hints', 'Show gesture hints on the fan');
for (const [slot, title] of GESTURE_SLOTS) {
  choice(`ball.gesture.${slot}`, `Gesture: ${title}`, actionsFor(slot), { level: (old, next) => (SENSITIVE_ACTIONS.has(next) ? 'confirm' : 'normal') });
}
choice('ball.edge', 'Edge of the line', ['left', 'right']);
number('ball.position', 'Height of the line (percent from the top)', 0, 100, 1);
number('ball.line-inset', 'Line inset (dp)', 0, 24, 2);
number('ball.pull-side', 'Long swipe sideways (dp)', 32, 160, 8);
number('ball.pull-up', 'Long swipe up (dp)', 32, 160, 8);
number('ball.pull-down', 'Long swipe down (dp)', 32, 160, 8);
number('ball.touch-width', 'Touch area width (dp)', 8, 40, 2);
number('ball.touch-height', 'Touch area height (dp)', 48, 160, 8);

// ---- Skip ads (the rules are the engine's) ----
info('skipads.accessibility', 'Skip ads accessibility service', { description: 'Turned on only in Android\'s accessibility settings, on the phone.' });
add({ id: 'skipads.off-apps', title: 'Apps where skipping ads is off', type: 'list', home: 'engine', level: (old, next) => (old.some(name => !next.includes(name)) ? 'confirm' : 'normal'), description: 'Package names. Removing one turns skipping on in that app (asks the person).' });
bool('skipads.builtin', 'Built-in skip rules', { home: 'engine', level: whenOn });
add({ id: 'skipads.sets-on', title: 'Imported rule sets that are on', type: 'list', home: 'engine', level: (old, next) => (next.some(name => !old.includes(name)) ? 'confirm' : 'normal'), description: 'Names of imported rule sets. Importing and deleting a set is done on the phone.' });

// ---- VPN ----
bool('vpn.on', 'VPN', { level: always });
choice('vpn.mode', 'VPN mode', ['rule', 'global', 'direct'], { level: (old, next) => (next === 'rule' ? 'normal' : 'confirm') });
bool('vpn.detailed-log', 'Detailed VPN log', { level: whenOn });
bool('vpn.test-less-often', 'Test nodes less often');
info('vpn.consent', 'Android\'s VPN consent');
choice('vpn.apps-mode', 'Which apps use the VPN', ['all', 'allow', 'deny'], { home: 'engine', level: always });
add({ id: 'vpn.apps', title: 'Apps of the VPN list', type: 'list', home: 'engine', level: always, description: 'Package names; how they count depends on vpn.apps-mode.' });

// ---- Private network ----
info('mesh.registered', 'Joined the private network');
bool('mesh.on', 'Private network', { level: always });
choice('mesh.idle-minutes', 'Stop the private network when idle (minutes, 0 never)', ['5', '10', '30', '60', '0']);
bool('mesh.wake-over-vpn', 'Allow waking over another VPN', { level: whenOn });

// ---- Shared clipboard ----
bool('clipboard.share', 'Share this phone\'s clipboard', { home: 'engine', level: whenOn });
bool('clipboard.bubble', 'Show copies beside the floating line', { level: whenOn });

// ---- Keyboard (T-Input) ----
bool('keyboard.voice', 'Keyboard voice input', { level: whenOn, description: 'Holding the keyboard\'s space bar records and sends the sound to the speech service.' });
bool('keyboard.clip-send', 'Keyboard sends copied text', { level: whenOn, description: 'While T-Input is the keyboard, copied text goes to the shared clipboard. Passwords and secrets are skipped.' });
choice('keyboard.start-in', 'Keyboard starts in', ['english', 'chinese', 'last'], { description: 'The language T-Input starts in each time it opens on a field; last: the one used last.' });
info('keyboard.word-sync', 'Keyboard word sync', { description: 'Shares the learned words between devices. Turned on or off only in the keyboard\'s settings on the phone.' });

// ---- Bluetooth battery ----
bool('bt-battery.on', 'Low battery reminder of Bluetooth devices', { level: whenOn });
choice('bt-battery.threshold', 'Remind below (percent)', ['30', '20', '10']);

// ---- Remote ADB ----
bool('adb.on', 'Remote ADB', { level: whenOn });
choice('adb.auto-off', 'Turn Remote ADB off after', ['30m', '1h', '4h', 'never'], { level: (old, next) => (next === 'never' ? 'confirm' : 'normal') });

// ---- T-Music ----
info('music.permission', 'Permission to read the music of the phone');
bool('music.show-short', 'Show short audio');
bool('music.show-lyrics', 'Now playing shows the lyrics');
choice('music.sort', 'Sort of the songs', ['TITLE', 'DATE_ADDED', 'ARTIST']);
bool('music.launcher-icon', 'T-Music icon on the home screen');

// ---- T-Agent Browser ----
bool('browser.on', 'T-Agent Browser', { level: whenOn, description: 'The phone\'s own web browser with its own icon; off until turned on. Android 10 or later.' });

const SETTINGS = Object.freeze(entries);
const byId = new Map(SETTINGS.map(entry => [entry.id, entry]));
const findSetting = id => byId.get(String(id)) || null;
const levelOf = (entry, old, next) => (typeof entry.level === 'function' ? entry.level(old, next) : entry.level);
const levelText = entry => (typeof entry.level === 'function' ? 'normal or confirm' : entry.level);

// What a phone says stands in the way of a change (`needs`), in words.
const NEEDS = Object.freeze({
  'accessibility': 'turn the accessibility service on in Android\'s accessibility settings',
  'vpn-consent': 'give Android\'s VPN consent: turn the VPN on once on the phone',
  'replace-vpn': 'another app\'s VPN is on: turn it on by hand on the phone and agree to replace it',
  'no-profile': 'the phone has no VPN profile yet: update it on the VPN screen',
  'vpn-core-missing': 'this build of the app has no VPN core',
  'join-failed': 'the phone could not join the private network: open VPN, Private network on the phone',
  'not-registered': 'the phone has not joined the private network yet',
  'bluetooth-permission': 'allow the Nearby devices permission for T-Agent',
  'notification-permission': 'allow notifications for T-Agent',
  'screen-lock': 'use the phone\'s screen lock',
  'music-permission': 'allow access to music',
  'screenshot-capability': 'turn the floating ball\'s accessibility service off and on again',
  'android-version': 'this Android version cannot do it',
  'clipboard-off': 'the Shared clipboard app must be on, and this phone must share',
  'no-engine': 'the app is not signed in',
  'refused-by-system': 'Android refused to start it now: open T-Agent on the phone and try again',
});

module.exports = { SETTINGS, findSetting, levelOf, levelText, NEEDS, GESTURE_ACTIONS };
